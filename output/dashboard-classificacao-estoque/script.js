// ============================================
// DASHBOARD DE CLASSIFICAÇÃO DE ESTOQUE
// Script que carrega dados reais do Protheus
// ============================================

let chartGrupos = null;
let chartTipos = null;
let chartValor = null;

// Mostrar status de carregamento
function mostrarStatus(mensagem) {
  const el = document.getElementById('status');
  el.textContent = mensagem;
  el.classList.remove('hidden');
}

function ocultarStatus() {
  document.getElementById('status').classList.add('hidden');
}

// Função auxiliar para formatar moeda
function formatarMoeda(valor) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(valor || 0);
}

// Função para fazer query no banco de dados
async function fazerQuery(source, query) {
  try {
    const resp = await fetch('/api/data/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, query })
    });

    if (!resp.ok) {
      let detalhe = `HTTP ${resp.status}`;
      try {
        const body = await resp.json();
        const d = body.detail || body;
        detalhe = `${d.error_type || 'erro'}: ${d.error_message || d.message || ''}`;
      } catch {}
      throw new Error(detalhe);
    }

    const data = await resp.json();
    if (data.truncated) {
      mostrarStatus(`Mostrando primeiras ${data.row_count} linhas (dados truncados).`);
    }
    return data.rows;
  } catch (erro) {
    mostrarStatus(`Erro ao carregar dados: ${erro.message}`);
    console.error(erro);
    return [];
  }
}

// 1. Distribuição de produtos por grupo
async function carregarDistribuicaoGrupos() {
  mostrarStatus('Carregando distribuição de grupos...');
  const dados = await fazerQuery('protheus', `
    SELECT B1_GRUPO, COUNT(*) AS QTD_PRODUTOS 
    FROM SB1010 
    WHERE D_E_L_E_T_ = ' ' 
    GROUP BY B1_GRUPO 
    ORDER BY QTD_PRODUTOS DESC
  `);

  if (dados.length === 0) return [];
  return dados;
}

// 2. Produtos agrupados por tipo
async function carregarDistribuicaoTipos() {
  const dados = await fazerQuery('protheus', `
    SELECT B1_TIPO, COUNT(*) AS QTD_PRODUTOS 
    FROM SB1010 
    WHERE D_E_L_E_T_ = ' ' 
    GROUP BY B1_TIPO 
    ORDER BY QTD_PRODUTOS DESC
  `);

  return dados;
}

// 3. Cobertura de grupos e tipos
async function carregarCobertura() {
  const dados = await fazerQuery('protheus', `
    SELECT 
      CASE WHEN B1_GRUPO IS NULL OR B1_GRUPO = '' THEN 'Sem Grupo' ELSE B1_GRUPO END AS GRUPO,
      CASE WHEN B1_TIPO IS NULL OR B1_TIPO = '' THEN 'Sem Tipo' ELSE B1_TIPO END AS TIPO,
      COUNT(*) AS QTD_PRODUTOS
    FROM SB1010
    WHERE D_E_L_E_T_ = ' '
    GROUP BY B1_GRUPO, B1_TIPO
    ORDER BY QTD_PRODUTOS DESC
  `);

  return dados;
}

// 4. Estoque valorizado por grupo
async function carregarValorEstoqueGrupo() {
  const dados = await fazerQuery('protheus', `
    SELECT B1.B1_GRUPO, SUM(B2.B2_QATU) AS QTD_ESTOQUE, SUM(B2.B2_VFIM1) AS VALOR_ESTOQUE
    FROM SB1010 B1
    INNER JOIN SB2010 B2 ON B1.B1_FILIAL = B2.B2_FILIAL AND B1.B1_COD = B2.B2_COD
    WHERE B1.D_E_L_E_T_ = ' ' AND B2.D_E_L_E_T_ = ' '
    GROUP BY B1.B1_GRUPO
    ORDER BY VALOR_ESTOQUE DESC
  `);

  return dados;
}

// Função para desenhar gráfico de barras (Grupos)
function desenharGraficoGrupos(dados) {
  const ctx = document.getElementById('chartGrupos').getContext('2d');
  
  if (chartGrupos) chartGrupos.destroy();
  
  chartGrupos = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: dados.map(d => d.b1_grupo || 'Sem Grupo'),
      datasets: [{
        label: 'Quantidade de Produtos',
        data: dados.map(d => d.qtd_produtos),
        backgroundColor: '#3B82F6',
        borderColor: '#1E40AF',
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: true, position: 'top' }
      },
      scales: {
        y: { beginAtZero: true }
      }
    }
  });
}

// Função para desenhar gráfico de pizza (Tipos)
function desenharGraficoTipos(dados) {
  const ctx = document.getElementById('chartTipos').getContext('2d');
  
  if (chartTipos) chartTipos.destroy();
  
  const cores = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#06B6D4', '#EC4899'];
  
  chartTipos = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: dados.map(d => d.b1_tipo || 'Sem Tipo'),
      datasets: [{
        data: dados.map(d => d.qtd_produtos),
        backgroundColor: cores.slice(0, dados.length),
        borderColor: '#fff',
        borderWidth: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: true, position: 'right' }
      }
    }
  });
}

// Função para desenhar gráfico de valor em estoque
function desenharGraficoValor(dados) {
  const ctx = document.getElementById('chartValor').getContext('2d');
  
  if (chartValor) chartValor.destroy();
  
  chartValor = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: dados.map(d => d.b1_grupo || 'Sem Grupo'),
      datasets: [{
        label: 'Valor em Estoque (R$)',
        data: dados.map(d => d.valor_estoque || 0),
        backgroundColor: '#8B5CF6',
        borderColor: '#6D28D9',
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { display: true, position: 'top' },
        tooltip: {
          callbacks: {
            label: function(context) {
              return formatarMoeda(context.parsed.y);
            }
          }
        }
      },
      scales: {
        y: { beginAtZero: true }
      }
    }
  });
}

// Função para preencher tabela de cobertura
function preencherTabelaCobertura(dados) {
  const tbody = document.getElementById('tabelaCobertura');
  tbody.innerHTML = '';

  if (dados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" class="px-6 py-4 text-center text-gray-500">Nenhum dado disponível</td></tr>';
    return;
  }

  dados.forEach(d => {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td class="px-6 py-4 text-sm text-gray-900">${d.grupo || '-'}</td>
      <td class="px-6 py-4 text-sm text-gray-900">${d.tipo || '-'}</td>
      <td class="px-6 py-4 text-sm text-right font-semibold text-gray-900">${d.qtd_produtos}</td>
    `;
    tbody.appendChild(row);
  });
}

// Função para atualizar KPIs
function atualizarKPIs(grupos, tipos, cobertura, valor) {
  // Total de produtos (soma dos grupos ou contagem única)
  const totalProdutos = grupos.reduce((sum, g) => sum + (g.qtd_produtos || 0), 0);
  document.getElementById('kpi-total-produtos').textContent = totalProdutos.toLocaleString('pt-BR');

  // Quantidade de grupos únicos (excluindo "Sem Grupo")
  const qtdGrupos = grupos.filter(g => g.b1_grupo && g.b1_grupo.trim() !== '').length;
  document.getElementById('kpi-grupos').textContent = qtdGrupos;

  // Quantidade de tipos únicos (excluindo "Sem Tipo")
  const qtdTipos = tipos.filter(t => t.b1_tipo && t.b1_tipo.trim() !== '').length;
  document.getElementById('kpi-tipos').textContent = qtdTipos;

  // Valor total em estoque
  const valorTotal = valor.reduce((sum, v) => sum + (v.valor_estoque || 0), 0);
  document.getElementById('kpi-valor-total').textContent = formatarMoeda(valorTotal);
}

// Função principal que coordena o carregamento
async function carregarDashboard() {
  mostrarStatus('Carregando dados do estoque...');

  // Carrega todos os dados em paralelo
  const [grupos, tipos, cobertura, valor] = await Promise.all([
    carregarDistribuicaoGrupos(),
    carregarDistribuicaoTipos(),
    carregarCobertura(),
    carregarValorEstoqueGrupo()
  ]);

  // Se houver erro (arrays vazios), não continuar
  if (grupos.length === 0 && tipos.length === 0 && cobertura.length === 0) {
    mostrarStatus('Erro: nenhum dado foi carregado do banco.');
    return;
  }

  // Atualizar gráficos
  if (grupos.length > 0) {
    desenharGraficoGrupos(grupos);
  }

  if (tipos.length > 0) {
    desenharGraficoTipos(tipos);
  }

  if (valor.length > 0) {
    desenharGraficoValor(valor);
  }

  if (cobertura.length > 0) {
    preencherTabelaCobertura(cobertura);
  }

  // Atualizar KPIs
  atualizarKPIs(grupos, tipos, cobertura, valor);

  ocultarStatus();
}

// Carregar dashboard ao abrir a página
window.addEventListener('DOMContentLoaded', carregarDashboard);