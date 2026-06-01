// Script para carregar dados de estoque do Metrics e exibir timeline

// Variáveis globais para armazenar dados
let dadosItens = [];
let graficoMeses = null;
let graficoQuartos = null;

// Função principal de carregamento
async function inicializar() {
    try {
        // Exibir status de carregamento
        exibirStatus('Carregando dados de estoque do Metrics...');
        
        // Carregar dados de itens com data de criação
        dadosItens = await carregarDadosItens();
        
        if (dadosItens.length === 0) {
            exibirStatus('Nenhum item encontrado no estoque.');
            return;
        }
        
        // Esconder status de carregamento
        document.getElementById('status').classList.add('hidden');
        
        // Processar e exibir dados
        processarDados();
        
    } catch (erro) {
        console.error('Erro ao carregar dados:', erro);
        exibirStatus('Erro ao carregar dados: ' + erro.message, true);
    }
}

// Função para carregar itens de estoque do Metrics
async function carregarDadosItens() {
    const resp = await fetch('/api/data/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            source: 'metrics',
            query: `
                SELECT 
                    id,
                    codigo,
                    descricao,
                    data_criacao,
                    categoria,
                    quantidade_atual
                FROM items_estoque
                WHERE data_criacao IS NOT NULL
                ORDER BY data_criacao DESC
                FETCH FIRST 500 ROWS ONLY
            `
        })
    });
    
    if (!resp.ok) {
        let detalhe = `HTTP ${resp.status}`;
        try {
            const body = await resp.json();
            const d = body.detail || body;
            detalhe = `${d.error_type || 'erro'}: ${d.error_message || d.message || ''}`;
        } catch (e) {
            /* resposta não é JSON */
        }
        throw new Error(detalhe);
    }
    
    const data = await resp.json();
    if (data.truncated) {
        exibirStatus(`Mostrando primeiras 500 linhas (total: ${data.row_count} itens).`, false);
    }
    
    return data.rows || [];
}

// Função para processar dados e gerar visualizações
function processarDados() {
    // Calcular KPIs
    const totalItens = dadosItens.length;
    const dataAgora = new Date();
    const data30DiasAtras = new Date(dataAgora.getTime() - 30 * 24 * 60 * 60 * 1000);
    
    const itensDadosMeses = agruparPorMes(dadosItens);
    const itensDadosQuartos = agruparPorQuarter(dadosItens);
    
    // Contar cadastros últimos 30 dias
    const cadastros30 = dadosItens.filter(item => {
        const dataCriacao = new Date(item.data_criacao);
        return dataCriacao >= data30DiasAtras;
    }).length;
    
    // Data mais antiga
    const dataMaisAntiga = dadosItens.length > 0 
        ? new Date(dadosItens[dadosItens.length - 1].data_criacao).toLocaleDateString('pt-BR')
        : '—';
    
    // Atualizar KPIs
    document.getElementById('kpi-total').textContent = totalItens.toLocaleString('pt-BR');
    document.getElementById('kpi-ultimos-30').textContent = cadastros30.toLocaleString('pt-BR');
    document.getElementById('kpi-data-antiga').textContent = dataMaisAntiga;
    
    // Renderizar gráficos
    renderizarGraficoMeses(itensDadosMeses);
    renderizarGraficoQuartos(itensDadosQuartos);
    
    // Preencher tabelas
    preencherTabelaItens();
    preencherTabelaTimeline(itensDadosMeses);
}

// Função para agrupar itens por mês
function agruparPorMes(itens) {
    const meses = {};
    
    itens.forEach(item => {
        const data = new Date(item.data_criacao);
        const chave = data.getFullYear() + '-' + String(data.getMonth() + 1).padStart(2, '0');
        const label = new Intl.DateTimeFormat('pt-BR', { year: 'numeric', month: 'long' }).format(data);
        
        if (!meses[chave]) {
            meses[chave] = { label, count: 0, data: data };
        }
        meses[chave].count++;
    });
    
    // Ordenar por data
    return Object.values(meses).sort((a, b) => a.data - b.data);
}

// Função para agrupar itens por quarter/ano
function agruparPorQuarter(itens) {
    const quarters = {};
    
    itens.forEach(item => {
        const data = new Date(item.data_criacao);
        const ano = data.getFullYear();
        const mes = data.getMonth() + 1;
        const quarter = Math.ceil(mes / 3);
        const chave = ano + '-Q' + quarter;
        const label = `${ano} Q${quarter}`;
        
        if (!quarters[chave]) {
            quarters[chave] = { label, count: 0 };
        }
        quarters[chave].count++;
    });
    
    // Ordenar por chave
    return Object.values(quarters).sort((a, b) => a.label.localeCompare(b.label));
}

// Função para renderizar gráfico de meses
function renderizarGraficoMeses(dados) {
    const ctx = document.getElementById('chartMeses').getContext('2d');
    
    // Destruir gráfico anterior se existir
    if (graficoMeses) {
        graficoMeses.destroy();
    }
    
    graficoMeses = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: dados.map(d => d.label),
            datasets: [{
                label: 'Cadastros',
                data: dados.map(d => d.count),
                backgroundColor: '#3b82f6',
                borderColor: '#1e40af',
                borderWidth: 1,
                borderRadius: 4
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
                    ticks: {
                        stepSize: 1
                    }
                }
            }
        }
    });
}

// Função para renderizar gráfico de quarters
function renderizarGraficoQuartos(dados) {
    const ctx = document.getElementById('chartQuartos').getContext('2d');
    
    // Destruir gráfico anterior se existir
    if (graficoQuartos) {
        graficoQuartos.destroy();
    }
    
    graficoQuartos = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: dados.map(d => d.label),
            datasets: [{
                data: dados.map(d => d.count),
                backgroundColor: [
                    '#3b82f6',
                    '#10b981',
                    '#f59e0b',
                    '#ef4444',
                    '#8b5cf6',
                    '#ec4899',
                    '#14b8a6',
                    '#f97316'
                ],
                borderColor: '#ffffff',
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'right'
                }
            }
        }
    });
}

// Função para preencher tabela de itens recentes
function preencherTabelaItens() {
    const tbody = document.getElementById('tbody-itens');
    tbody.innerHTML = '';
    
    // Mostrar apenas os últimos 50
    const itensExibicao = dadosItens.slice(0, 50);
    
    if (itensExibicao.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="px-4 py-3 text-center text-gray-500">Nenhum item encontrado</td></tr>';
        return;
    }
    
    itensExibicao.forEach(item => {
        const dataCriacao = new Date(item.data_criacao);
        const dataFormatada = dataCriacao.toLocaleDateString('pt-BR');
        
        const tr = document.createElement('tr');
        tr.classList.add('hover:bg-gray-50');
        tr.innerHTML = `
            <td class="px-4 py-3 text-gray-900 font-mono">${item.codigo || item.id || '—'}</td>
            <td class="px-4 py-3 text-gray-700">${item.descricao || '—'}</td>
            <td class="px-4 py-3 text-gray-600">${dataFormatada}</td>
            <td class="px-4 py-3 text-gray-600">${item.categoria || '—'}</td>
        `;
        tbody.appendChild(tr);
    });
}

// Função para preencher tabela de timeline
function preencherTabelaTimeline(dadosMeses) {
    const tbody = document.getElementById('tbody-timeline');
    tbody.innerHTML = '';
    
    if (dadosMeses.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="px-4 py-3 text-center text-gray-500">Nenhum dado de timeline</td></tr>';
        return;
    }
    
    let acumulado = 0;
    
    dadosMeses.forEach((mes, indice) => {
        acumulado += mes.count;
        const variacao = indice === 0 ? '—' : `+${mes.count}`;
        const variacaoClass = indice === 0 ? '' : 'text-green-600';
        
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td class="px-4 py-3 font-semibold text-gray-900">${mes.label}</td>
            <td class="px-4 py-3 text-right text-gray-700">${mes.count.toLocaleString('pt-BR')}</td>
            <td class="px-4 py-3 text-right font-semibold text-blue-600">${acumulado.toLocaleString('pt-BR')}</td>
            <td class="px-4 py-3 text-center ${variacaoClass}">${variacao}</td>
        `;
        tbody.appendChild(tr);
    });
}

// Função utilitária para exibir status
function exibirStatus(mensagem, ehErro = false) {
    const statusDiv = document.getElementById('status');
    statusDiv.textContent = mensagem;
    statusDiv.classList.remove('hidden');
    if (ehErro) {
        statusDiv.classList.remove('bg-blue-100', 'text-blue-700');
        statusDiv.classList.add('bg-red-100', 'text-red-700');
    } else {
        statusDiv.classList.remove('bg-red-100', 'text-red-700');
        statusDiv.classList.add('bg-blue-100', 'text-blue-700');
    }
}

// Inicializar o dashboard ao carregar a página
document.addEventListener('DOMContentLoaded', inicializar);