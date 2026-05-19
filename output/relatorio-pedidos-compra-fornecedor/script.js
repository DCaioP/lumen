// Variáveis globais
let dadosCompletos = [];
let gráficoBarras = null;
let gráficoPizza = null;

// Função para buscar dados do backend
async function carregarDados() {
    try {
        const response = await fetch('/api/pedidos-ultimos-6-meses');
        if (!response.ok) throw new Error('Erro ao buscar dados');
        
        dadosCompletos = await response.json();
        atualizarDashboard();
        esconderCarregamento();
    } catch (erro) {
        console.error('Erro:', erro);
        document.getElementById('loading').innerHTML = 
            '<p class="font-semibold text-red-700">❌ Erro ao carregar dados. Verifique a conexão com o servidor.</p>';
    }
}

// Função para esconder o carregamento e mostrar conteúdo
function esconderCarregamento() {
    document.getElementById('loading').style.display = 'none';
    document.getElementById('kpiContainer').style.display = 'grid';
    document.getElementById('filtrosContainer').style.display = 'block';
    document.getElementById('chartsContainer').style.display = 'grid';
    document.getElementById('tabelaContainer').style.display = 'block';
}

// Função para atualizar o dashboard
function atualizarDashboard(fornecedorFiltrado = '') {
    // Filtrar dados se necessário
    let dados = dadosCompletos;
    if (fornecedorFiltrado) {
        dados = dadosCompletos.filter(p => p.c7_fornece === fornecedorFiltrado);
    }

    // Atualizar KPIs
    atualizarKPIs(dados);

    // Atualizar filtro de fornecedores
    preencherFiltroFornecedores();

    // Atualizar gráficos
    atualizarGráficos(dados);

    // Atualizar tabela
    preencherTabela(dados);

    // Atualizar data
    document.getElementById('dataAtualizacao').textContent = new Date().toLocaleString('pt-BR');
}

// Função para atualizar KPIs
function atualizarKPIs(dados) {
    const totalPedidos = dados.length;
    const valorTotal = dados.reduce((sum, p) => sum + parseFloat(p.c7_total || 0), 0);
    const fornecedoresUnicos = new Set(dados.map(p => p.c7_fornece)).size;

    document.getElementById('totalPedidos').textContent = totalPedidos.toLocaleString('pt-BR');
    document.getElementById('valorTotal').textContent = 'R$ ' + valorTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    document.getElementById('totalFornecedores').textContent = fornecedoresUnicos.toLocaleString('pt-BR');
}

// Função para preencher filtro de fornecedores
function preencherFiltroFornecedores() {
    const select = document.getElementById('filtroFornecedor');
    const fornecedoresUnicos = [...new Set(dadosCompletos.map(p => p.c7_fornece))];
    
    // Limpar opções (exceto a primeira)
    while (select.options.length > 1) {
        select.remove(1);
    }

    // Adicionar fornecedores
    fornecedoresUnicos.forEach(fornecedor => {
        const option = document.createElement('option');
        option.value = fornecedor;
        option.textContent = `${fornecedor} - ${dadosCompletos.find(p => p.c7_fornece === fornecedor)?.a2_nome || 'Desconhecido'}`;
        select.appendChild(option);
    });
}

// Função para atualizar gráficos
function atualizarGráficos(dados) {
    // Agrupar dados por fornecedor
    const porFornecedor = {};
    dados.forEach(pedido => {
        const fornecedor = `${pedido.c7_fornece} - ${pedido.a2_nome}`;
        if (!porFornecedor[fornecedor]) {
            porFornecedor[fornecedor] = { quantidade: 0, valor: 0 };
        }
        porFornecedor[fornecedor].quantidade += 1;
        porFornecedor[fornecedor].valor += parseFloat(pedido.c7_total || 0);
    });

    const fornecedores = Object.keys(porFornecedor);
    const quantidades = Object.values(porFornecedor).map(f => f.quantidade);
    const valores = Object.values(porFornecedor).map(f => f.valor);

    // Cores para os gráficos
    const cores = [
        '#667eea', '#764ba2', '#f093fb', '#4facfe', '#00f2fe',
        '#43e97b', '#fa709a', '#fee140', '#30cfd0', '#a8edea'
    ];
    const coresGeradas = fornecedores.map((_, i) => cores[i % cores.length]);

    // Gráfico de Barras
    const ctxBarras = document.getElementById('chartBarras').getContext('2d');
    if (gráficoBarras) gráficoBarras.destroy();
    gráficoBarras = new Chart(ctxBarras, {
        type: 'bar',
        data: {
            labels: fornecedores,
            datasets: [{
                label: 'Quantidade de Pedidos',
                data: quantidades,
                backgroundColor: coresGeradas,
                borderRadius: 5
            }]
        },
        options: {
            responsive: true,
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
                        text: 'Quantidade de Pedidos'
                    }
                }
            }
        }
    });

    // Gráfico de Pizza
    const ctxPizza = document.getElementById('chartPizza').getContext('2d');
    if (gráficoPizza) gráficoPizza.destroy();
    gráficoPizza = new Chart(ctxPizza, {
        type: 'doughnut',
        data: {
            labels: fornecedores,
            datasets: [{
                data: valores,
                backgroundColor: coresGeradas,
                borderColor: '#fff',
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            plugins: {
                legend: {
                    position: 'right'
                },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            return 'R$ ' + context.parsed.toLocaleString('pt-BR', { minimumFractionDigits: 2 });
                        }
                    }
                }
            }
        }
    });
}

// Função para preencher tabela
function preencherTabela(dados) {
    const tbody = document.getElementById('tabelaPedidos');
    tbody.innerHTML = '';

    dados.forEach(pedido => {
        const tr = document.createElement('tr');
        const dataFormatada = new Date(pedido.c7_emissao).toLocaleDateString('pt-BR');
        const valorFormatado = parseFloat(pedido.c7_total).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        
        tr.innerHTML = `
            <td class="px-4 py-2 text-gray-700">${pedido.c7_num}</td>
            <td class="px-4 py-2 text-gray-700">${pedido.a2_nome}</td>
            <td class="px-4 py-2 text-gray-700">${pedido.c7_fornece}</td>
            <td class="px-4 py-2 text-gray-700">${dataFormatada}</td>
            <td class="px-4 py-2 text-right text-gray-700 font-semibold">R$ ${valorFormatado}</td>
        `;
        tbody.appendChild(tr);
    });
}

// Event listener para filtro
document.getElementById('filtroFornecedor').addEventListener('change', (e) => {
    atualizarDashboard(e.target.value);
});

// Carregar dados ao iniciar
window.addEventListener('load', carregarDados);