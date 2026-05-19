// Função para carregar dados de vendas mensais do banco Protheus
async function carregarDadosVendas() {
  try {
    // Atualizar status
    document.getElementById('status').textContent = 'Carregando dados de vendas...';
    document.getElementById('status').classList.remove('bg-blue-100', 'text-blue-800');
    document.getElementById('status').classList.add('bg-blue-100', 'text-blue-800');

    // Fazer requisição para obter dados mensais de vendas
    const resp = await fetch('/api/data/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'protheus',
        query: `
          SELECT TO_CHAR(F2_EMISSAO, 'MM/YYYY') AS mes,
                 SUM(F2_VALBRUT) AS valor_mes,
                 COUNT(DISTINCT F2_DOC) AS qtd_notas,
                 COUNT(DISTINCT F2_CLIENTE) AS qtd_clientes
          FROM SF2010
          WHERE F2_EMISSAO >= TO_CHAR(ADD_MONTHS(SYSDATE, -11), 'YYYYMMDD')
          GROUP BY TO_CHAR(F2_EMISSAO, 'MM/YYYY')
          ORDER BY TO_CHAR(F2_EMISSAO, 'YYYYMM')
        `
      })
    });

    if (!resp.ok) {
      throw new Error(`Erro ${resp.status} ao carregar dados`);
    }

    const data = await resp.json();
    
    if (!data.rows || data.rows.length === 0) {
      document.getElementById('status').textContent = 'Nenhum dado de vendas encontrado nos últimos 12 meses.';
      document.getElementById('status').classList.remove('bg-blue-100', 'text-blue-800');
      document.getElementById('status').classList.add('bg-yellow-100', 'text-yellow-800');
      return;
    }

    // Processar dados para os KPIs
    let totalVendas = 0;
    let totalNotas = 0;
    let clientesUnicos = new Set();

    const meses = [];
    const valores = [];

    data.rows.forEach(row => {
      totalVendas += parseFloat(row.valor_mes || 0);
      totalNotas += parseInt(row.qtd_notas || 0);
      if (row.qtd_clientes) {
        clientesUnicos.add(row.qtd_clientes);
      }
      meses.push(row.mes);
      valores.push(parseFloat(row.valor_mes || 0));
    });

    const totalClientes = data.rows.reduce((acc, row) => acc + parseInt(row.qtd_clientes || 0), 0);
    const ticketMedio = totalNotas > 0 ? totalVendas / totalNotas : 0;

    // Atualizar KPIs
    document.getElementById('kpi-total-vendas').textContent = 
      'R$ ' + formatarMoeda(totalVendas);
    document.getElementById('kpi-qtd-notas').textContent = 
      formatarNumero(totalNotas);
    document.getElementById('kpi-ticket-medio').textContent = 
      'R$ ' + formatarMoeda(ticketMedio);
    document.getElementById('kpi-clientes-ativos').textContent = 
      formatarNumero(totalClientes);

    // Criar gráfico de barras
    criarGrafico(meses, valores);

    // Ocultar status de sucesso
    document.getElementById('status').style.display = 'none';

  } catch (erro) {
    console.error('Erro ao carregar dados:', erro);
    document.getElementById('status').textContent = 
      'Erro ao carregar dados: ' + erro.message;
    document.getElementById('status').classList.remove('bg-blue-100', 'text-blue-800');
    document.getElementById('status').classList.add('bg-red-100', 'text-red-800');
  }
}

// Função para criar o gráfico de vendas mensais
function criarGrafico(meses, valores) {
  const ctx = document.getElementById('grafico-vendas').getContext('2d');
  
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: meses,
      datasets: [{
        label: 'Faturamento (R$)',
        data: valores,
        backgroundColor: 'rgba(34, 197, 94, 0.7)',
        borderColor: 'rgba(34, 197, 94, 1)',
        borderWidth: 2,
        borderRadius: 5,
        hoverBackgroundColor: 'rgba(34, 197, 94, 0.9)'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          position: 'top'
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          title: {
            display: true,
            text: 'Valor (R$)'
          }
        }
      }
    }
  });
}

// Função auxiliar para formatar moeda
function formatarMoeda(valor) {
  return valor.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
}

// Função auxiliar para formatar número
function formatarNumero(valor) {
  return valor.toLocaleString('pt-BR');
}

// Carregar dados ao abrir a página
window.addEventListener('DOMContentLoaded', carregarDadosVendas);