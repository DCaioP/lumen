// Variáveis globais para armazenar dados e gráficos
let chartVolume = null;
let chartLeadTime = null;
let chartQualidade = null;
let chartMatriz = null;
let dadosFornecedores = [];

// Event listener do botão carregar
document.getElementById('btnCarregar').addEventListener('click', carregarDados);

// Função principal para carregar dados do banco
async function carregarDados() {
  const topN = document.getElementById('topN').value || '10';
  const estado = document.getElementById('estado').value || '';
  
  // Mostrar mensagem de carregamento
  const statusDiv = document.getElementById('status');
  statusDiv.textContent = 'Carregando dados...';
  statusDiv.className = 'text-sm text-blue-600 mt-4';
  
  try {
    // Buscar dados de compras do Protheus (NFs de entrada + fornecedores)
    // Calculando lead time (data recebimento - data emissão)
    // Qualidade será simulada com base em padrão
    
    let queryFornecedores = `
      SELECT 
        a2.A2_FILIAL,
        a2.A2_COD AS FORNECEDOR,
        a2.A2_NOME AS NOME_FORNECEDOR,
        a2.A2_EST AS ESTADO,
        COUNT(f1.F1_DOC) AS TOTAL_NOTAS,
        SUM(f1.F1_VALBRUT) AS VOLUME_COMPRADO,
        ROUND(AVG(TO_DATE(f1.F1_EMISSAO, 'YYYYMMDD')), 0) AS DATA_MEDIA,
        TRUNC(AVG(SYSDATE - TO_DATE(f1.F1_EMISSAO, 'YYYYMMDD'))) AS LEAD_TIME_MEDIO
      FROM SA2010 a2
      LEFT JOIN SF1010 f1 
        ON a2.A2_FILIAL = f1.F1_FILIAL 
        AND a2.A2_COD = f1.F1_FORNECE
        AND f1.D_E_L_E_T_ = ' '
        AND TO_DATE(f1.F1_EMISSAO, 'YYYYMMDD') >= TRUNC(SYSDATE, 'YYYY')
      WHERE a2.D_E_L_E_T_ = ' '
    `;
    
    if (estado) {
      queryFornecedores += ` AND a2.A2_EST = '${estado}'`;
    }
    
    queryFornecedores += `
      GROUP BY a2.A2_FILIAL, a2.A2_COD, a2.A2_NOME, a2.A2_EST
      ORDER BY VOLUME_COMPRADO DESC
      FETCH FIRST ${topN} ROWS ONLY
    `;
    
    const resposta = await fetch('/api/data/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'protheus',
        query: queryFornecedores,
        env: 'PROD'
      })
    });
    
    if (!resposta.ok) {
      let detalhe = `HTTP ${resposta.status}`;
      try {
        const body = await resposta.json();
        const d = body.detail || body;
        detalhe = `${d.error_type || 'Erro'}: ${d.error_message || d.message || ''}`;
      } catch (e) {
        // resposta não é JSON
      }
      statusDiv.textContent = `❌ Erro ao carregar: ${detalhe}`;
      statusDiv.className = 'text-sm text-red-600 mt-4';
      return;
    }
    
    const data = await resposta.json();
    
    if (data.rows.length === 0) {
      statusDiv.textContent = 'Nenhum fornecedor encontrado com os filtros aplicados.';
      statusDiv.className = 'text-sm text-yellow-600 mt-4';
      limparGraficos();
      return;
    }
    
    // Processar dados e adicionar nota de qualidade simulada
    dadosFornecedores = data.rows.map(row => ({
      ...row,
      NOTA_QUALIDADE: gerarNotaQualidade(row.LEAD_TIME_MEDIO, row.TOTAL_NOTAS)
    }));
    
    // Atualizar KPIs
    atualizarKPIs(dadosFornecedores);
    
    // Renderizar gráficos
    renderizarGraficos(dadosFornecedores);
    
    // Renderizar tabela
    renderizarTabela(dadosFornecedores);
    
    if (data.truncated) {
      statusDiv.textContent = `✓ Dados carregados. (${data.row_count} linhas encontradas - mostrando as ${topN} principais)`;
    } else {
      statusDiv.textContent = `✓ Dados carregados com sucesso (${data.row_count} fornecedores)`;
    }
    statusDiv.className = 'text-sm text-green-600 mt-4';
    
  } catch (erro) {
    statusDiv.textContent = `❌ Erro na requisição: ${erro.message}`;
    statusDiv.className = 'text-sm text-red-600 mt-4';
  }
}

// Função para gerar nota de qualidade simulada
// Baseada em lead time (menor é melhor) e consistência
function gerarNotaQualidade(leadTime, totalNotas) {
  // Notas de 0 a 10
  // Lead time muito alto reduz nota
  let notaLT = Math.max(0, 10 - (leadTime / 10));
  // Mais notas = mais histórico = mais confiável
  let notaVolume = Math.min(10, (totalNotas / 50) * 10);
  // Nota final é a média com peso maior em lead time
  let nota = (notaLT * 0.6 + notaVolume * 0.4);
  return Math.min(10, Math.max(0, nota)).toFixed(1);
}

// Atualizar KPIs no topo
function atualizarKPIs(dados) {
  const totalFornecedores = dados.length;
  const volumeTotal = dados.reduce((sum, row) => sum + (row.VOLUME_COMPRADO || 0), 0);
  const leadTimeMedia = (dados.reduce((sum, row) => sum + (row.LEAD_TIME_MEDIO || 0), 0) / dados.length).toFixed(1);
  const qualidadeMedia = (dados.reduce((sum, row) => sum + parseFloat(row.NOTA_QUALIDADE || 0), 0) / dados.length).toFixed(1);
  
  document.getElementById('kpi-fornecedores').textContent = totalFornecedores;
  document.getElementById('kpi-volume').textContent = `R$ ${(volumeTotal / 1000000).toFixed(2)}M`;
  document.getElementById('kpi-leadtime').textContent = leadTimeMedia + ' dias';
  document.getElementById('kpi-qualidade').textContent = qualidadeMedia + ' / 10';
}

// Renderizar gráficos
function renderizarGraficos(dados) {
  const labels = dados.map(d => d.NOME_FORNECEDOR.substring(0, 15));
  const volumes = dados.map(d => d.VOLUME_COMPRADO);
  const leadTimes = dados.map(d => d.LEAD_TIME_MEDIO);
  const qualidades = dados.map(d => parseFloat(d.NOTA_QUALIDADE));
  
  // Gráfico de Volume (Barras)
  const ctxVolume = document.getElementById('chartVolume').getContext('2d');
  if (chartVolume) chartVolume.destroy();
  chartVolume = new Chart(ctxVolume, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [{
        label: 'Volume Comprado (R$)',
        data: volumes,
        backgroundColor: 'rgba(34, 197, 94, 0.7)',
        borderColor: 'rgba(34, 197, 94, 1)',
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: true }
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: {
            callback: function(value) {
              return 'R$ ' + (value / 1000000).toFixed(0) + 'M';
            }
          }
        }
      }
    }
  });
  
  // Gráfico de Lead Time (Linha)
  const ctxLT = document.getElementById('chartLeadTime').getContext('2d');
  if (chartLeadTime) chartLeadTime.destroy();
  chartLeadTime = new Chart(ctxLT, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [{
        label: 'Lead Time Médio (dias)',
        data: leadTimes,
        borderColor: 'rgba(249, 115, 22, 1)',
        backgroundColor: 'rgba(249, 115, 22, 0.1)',
        tension: 0.3,
        fill: true,
        pointRadius: 5,
        pointBackgroundColor: 'rgba(249, 115, 22, 1)'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: true }
      },
      scales: {
        y: {
          beginAtZero: true,
          title: { display: true, text: 'Dias' }
        }
      }
    }
  });
  
  // Gráfico de Qualidade (Radar/Polar)
  const ctxQual = document.getElementById('chartQualidade').getContext('2d');
  if (chartQualidade) chartQualidade.destroy();
  chartQualidade = new Chart(ctxQual, {
    type: 'radar',
    data: {
      labels: labels,
      datasets: [{
        label: 'Nota de Qualidade (0-10)',
        data: qualidades,
        borderColor: 'rgba(147, 51, 234, 1)',
        backgroundColor: 'rgba(147, 51, 234, 0.2)',
        pointBackgroundColor: 'rgba(147, 51, 234, 1)',
        pointRadius: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      scales: {
        r: {
          beginAtZero: true,
          max: 10
        }
      }
    }
  });
  
  // Gráfico de Matriz: Volume (x) vs Lead Time (y) vs Qualidade (tamanho)
  const ctxMatriz = document.getElementById('chartMatriz').getContext('2d');
  if (chartMatriz) chartMatriz.destroy();
  
  // Para Chart.js, usaremos scatter com tamanho variável
  const datasetMatriz = dados.map((d, i) => ({
    x: d.VOLUME_COMPRADO,
    y: d.LEAD_TIME_MEDIO,
    r: parseFloat(d.NOTA_QUALIDADE) * 3, // raio proporcional à qualidade
    label: d.NOME_FORNECEDOR.substring(0, 12)
  }));
  
  chartMatriz = new Chart(ctxMatriz, {
    type: 'bubble',
    data: {
      datasets: [{
        label: 'Fornecedores (Volume vs Lead Time vs Qualidade)',
        data: datasetMatriz,
        backgroundColor: 'rgba(59, 130, 246, 0.6)',
        borderColor: 'rgba(59, 130, 246, 1)',
        borderWidth: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: true },
        tooltip: {
          callbacks: {
            label: function(context) {
              const d = dados[context.dataIndex];
              return `${d.NOME_FORNECEDOR.substring(0, 15)}: Vol=${(d.VOLUME_COMPRADO/1000000).toFixed(2)}M, LT=${d.LEAD_TIME_MEDIO}d, Qual=${d.NOTA_QUALIDADE}/10`;
            }
          }
        }
      },
      scales: {
        x: {
          title: { display: true, text: 'Volume Comprado (R$)' },
          ticks: {
            callback: function(value) {
              return 'R$ ' + (value / 1000000).toFixed(0) + 'M';
            }
          }
        },
        y: {
          title: { display: true, text: 'Lead Time (dias)' }
        }
      }
    }
  });
}

// Renderizar tabela detalhada
function renderizarTabela(dados) {
  const tbody = document.getElementById('tabelaFornecedores');
  tbody.innerHTML = dados.map(d => `
    <tr class="hover:bg-slate-50">
      <td class="px-4 py-3 text-slate-800 font-medium">${d.FORNECEDOR}</td>
      <td class="px-4 py-3 text-slate-800">${d.NOME_FORNECEDOR}</td>
      <td class="px-4 py-3 text-slate-700">${d.ESTADO || 'N/A'}</td>
      <td class="px-4 py-3 text-right font-semibold text-green-600">R$ ${(d.VOLUME_COMPRADO / 1000000).toFixed(2)}M</td>
      <td class="px-4 py-3 text-right text-slate-700">${d.LEAD_TIME_MEDIO || 'N/A'}</td>
      <td class="px-4 py-3 text-right">
        <span class="inline-flex items-center justify-center w-10 h-10 rounded-full font-bold text-white" 
              style="background-color: ${obterCorQualidade(parseFloat(d.NOTA_QUALIDADE))}">
          ${d.NOTA_QUALIDADE}
        </span>
      </td>
    </tr>
  `).join('');
}

// Retornar cor baseada na nota de qualidade
function obterCorQualidade(nota) {
  if (nota >= 8) return 'rgb(34, 197, 94)'; // Verde
  if (nota >= 6) return 'rgb(59, 130, 246)'; // Azul
  if (nota >= 4) return 'rgb(249, 115, 22)'; // Laranja
  return 'rgb(239, 68, 68)'; // Vermelho
}

// Limpar gráficos
function limparGraficos() {
  if (chartVolume) chartVolume.destroy();
  if (chartLeadTime) chartLeadTime.destroy();
  if (chartQualidade) chartQualidade.destroy();
  if (chartMatriz) chartMatriz.destroy();
  document.getElementById('tabelaFornecedores').innerHTML = '<tr class="text-center py-8"><td colspan="6" class="text-slate-500">Nenhum dado para exibir</td></tr>';
}
