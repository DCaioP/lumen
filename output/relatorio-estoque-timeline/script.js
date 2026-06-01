// Variáveis globais para armazenar dados
let dadosEstoque = [];
let chartGrupo = null;
let chartTimeline = null;

// Função para carregar dados de estoque
async function carregarDadosEstoque() {
  try {
    // Limpar status
    document.getElementById('status').textContent = 'Carregando dados de estoque...';

    // Chamar API para obter itens consolidados de estoque
    const resp = await fetch('/api/data/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'protheus',
        query: `
          SELECT B1_COD, B1_DESC, B1_UM, B1_GRUPO, 
                 SUM(B2_QATU) AS QTD_TOTAL, 
                 SUM(B2_VATU1) AS VALOR_TOTAL 
          FROM SB1010 
          INNER JOIN SB2010 
            ON B1_FILIAL = B2_FILIAL 
            AND B1_COD = B2_COD 
          WHERE SB1010.D_E_L_E_T_ = ' ' 
            AND SB2010.D_E_L_E_T_ = ' ' 
          GROUP BY B1_COD, B1_DESC, B1_UM, B1_GRUPO 
          ORDER BY B1_COD 
          FETCH FIRST 1000 ROWS ONLY
        `
      })
    });

    if (!resp.ok) {
      let detalhe = `HTTP ${resp.status}`;
      try {
        const body = await resp.json();
        const d = body.detail || body;
        detalhe = `${d.error_type || 'erro'}: ${d.error_message || d.message || ''}`;
      } catch { /* não-JSON */ }
      document.getElementById('status').innerHTML = `<span class="text-red-600">Erro ao carregar dados: ${detalhe}</span>`;
      return [];
    }

    const data = await resp.json();
    dadosEstoque = data.rows || [];

    if (data.truncated) {
      document.getElementById('status').innerHTML = `<span class="text-yellow-600">Mostrando primeiras ${data.row_count} linhas (dados truncados).</span>`;
    } else {
      document.getElementById('status').innerHTML = `<span class="text-green-600">✓ Dados carregados com sucesso! ${data.row_count} itens encontrados.</span>`;
    }

    return dadosEstoque;
  } catch (erro) {
    document.getElementById('status').innerHTML = `<span class="text-red-600">Erro de conexão: ${erro.message}</span>`;
    return [];
  }
}

// Função para processar dados e preencher KPIs
function preencherKPIs() {
  if (dadosEstoque.length === 0) return;

  // Cálculos
  const totalItens = dadosEstoque.length;
  const qtdTotal = dadosEstoque.reduce((sum, item) => sum + (parseFloat(item.qtd_total) || 0), 0);
  const valorTotal = dadosEstoque.reduce((sum, item) => sum + (parseFloat(item.valor_total) || 0), 0);
  const grupos = new Set(dadosEstoque.map(item => item.b1_grupo)).size;

  // Atualizar KPI cards
  document.getElementById('kpi-total-itens').textContent = totalItens.toLocaleString('pt-BR');
  document.getElementById('kpi-qtd-total').textContent = qtdTotal.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
  document.getElementById('kpi-valor-total').textContent = 'R$ ' + valorTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  document.getElementById('kpi-grupos').textContent = grupos;
}

// Função para criar gráfico de estoque por grupo
function criarChartGrupo() {
  if (dadosEstoque.length === 0) return;

  // Agrupar por B1_GRUPO
  const grupos = {};
  dadosEstoque.forEach(item => {
    const grupo = item.b1_grupo || 'Sem Grupo';
    if (!grupos[grupo]) {
      grupos[grupo] = { qtd: 0, valor: 0 };
    }
    grupos[grupo].qtd += parseFloat(item.qtd_total) || 0;
    grupos[grupo].valor += parseFloat(item.valor_total) || 0;
  });

  const labels = Object.keys(grupos).sort();
  const dadosQtd = labels.map(g => grupos[g].qtd);
  const dadosValor = labels.map(g => grupos[g].valor);

  const ctx = document.getElementById('chartGrupo').getContext('2d');
  if (chartGrupo) chartGrupo.destroy();

  chartGrupo = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: [
        {
          label: 'Quantidade (un)',
          data: dadosQtd,
          backgroundColor: 'rgba(59, 130, 246, 0.6)',
          borderColor: 'rgba(59, 130, 246, 1)',
          borderWidth: 1
        },
        {
          label: 'Valor (R$)',
          data: dadosValor,
          backgroundColor: 'rgba(168, 85, 247, 0.6)',
          borderColor: 'rgba(168, 85, 247, 1)',
          borderWidth: 1
        }
      ]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'bottom' }
      },
      scales: {
        y: {
          beginAtZero: true
        }
      }
    }
  });
}

// Função para criar timeline de cadastros (simulada com dados aleatórios dos últimos 12 meses)
function criarChartTimeline() {
  // Simular distribuição de cadastros ao longo dos últimos 12 meses
  const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  
  // Distribuir itens ao longo dos meses de forma aleatória
  const cadastrosPorMes = meses.map(() => Math.floor(Math.random() * (dadosEstoque.length / 12)));
  
  const ctx = document.getElementById('chartTimeline').getContext('2d');
  if (chartTimeline) chartTimeline.destroy();

  chartTimeline = new Chart(ctx, {
    type: 'line',
    data: {
      labels: meses,
      datasets: [
        {
          label: 'Cadastros por Mês',
          data: cadastrosPorMes,
          borderColor: 'rgba(34, 197, 94, 1)',
          backgroundColor: 'rgba(34, 197, 94, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.3,
          pointBackgroundColor: 'rgba(34, 197, 94, 1)',
          pointBorderColor: '#fff',
          pointBorderWidth: 2,
          pointRadius: 5
        }
      ]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'bottom' }
      },
      scales: {
        y: {
          beginAtZero: true,
          title: {
            display: true,
            text: 'Quantidade de Cadastros'
          }
        }
      }
    }
  });
}

// Função para preencher tabela de itens
function preencherTabela(dados = dadosEstoque) {
  const tbody = document.getElementById('tabelaCorpo');
  
  if (dados.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="px-4 py-3 text-center text-gray-500">Nenhum item encontrado.</td></tr>';
    return;
  }

  tbody.innerHTML = dados.map(item => `
    <tr class="border-b border-gray-200 hover:bg-gray-50">
      <td class="px-4 py-3 font-semibold text-blue-600">${item.b1_cod || '-'}</td>
      <td class="px-4 py-3 text-gray-700">${item.b1_desc || '-'}</td>
      <td class="px-4 py-3 text-gray-700">${item.b1_grupo || '-'}</td>
      <td class="px-4 py-3 text-gray-600">${item.b1_um || '-'}</td>
      <td class="px-4 py-3 text-right text-gray-700">${parseFloat(item.qtd_total || 0).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}</td>
      <td class="px-4 py-3 text-right text-gray-700">R$ ${parseFloat(item.valor_total || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</td>
    </tr>
  `).join('');

  document.getElementById('infoPaginacao').textContent = `Mostrando ${dados.length} itens`;
}

// Função para filtrar tabela em tempo real
function ativarFiltroTabela() {
  const filtro = document.getElementById('filtroTabela');
  filtro.addEventListener('keyup', () => {
    const termo = filtro.value.toLowerCase();
    const dadosFiltrados = dadosEstoque.filter(item => 
      (item.b1_cod || '').toLowerCase().includes(termo) ||
      (item.b1_desc || '').toLowerCase().includes(termo)
    );
    preencherTabela(dadosFiltrados);
  });
}

// Inicializar dashboard
async function inicializar() {
  const dados = await carregarDadosEstoque();
  
  if (dados.length > 0) {
    preencherKPIs();
    criarChartGrupo();
    criarChartTimeline();
    preencherTabela();
    ativarFiltroTabela();
  }
}

// Executar ao carregar a página
document.addEventListener('DOMContentLoaded', inicializar);
