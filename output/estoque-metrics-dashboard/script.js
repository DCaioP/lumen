// ========================================
// VARIÁVEIS GLOBAIS
// ========================================
let dadosCompletos = []; // Armazena todos os dados carregados
let graficoQuantidade = null;
let graficoValor = null;

// ========================================
// FUNÇÃO PRINCIPAL DE CARREGAMENTO
// ========================================
async function carregarDados() {
    // Mostra status de carregamento
    document.getElementById('status').classList.remove('hidden');
    document.getElementById('status').textContent = '⏳ Carregando dados...';

    try {
        // Faz requisição POST para o endpoint /api/data/query da Lumen
        // que executa a query no banco de dados Metrics
        const resposta = await fetch('/api/data/query', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                source: 'metrics',  // Fonte de dados: Metrics
                query: `
                    SELECT 
                        codigo,
                        descricao,
                        unidade,
                        quantidade,
                        valor_unitario,
                        ROUND(quantidade * valor_unitario, 2) AS valor_total
                    FROM estoque
                    WHERE quantidade > 0
                    ORDER BY descricao
                `,
                env: 'PROD'
            })
        });

        // Verifica se a requisição foi bem-sucedida
        if (!resposta.ok) {
            // Se houver erro, tenta extrair a mensagem de erro
            let mensagemErro = `Erro HTTP ${resposta.status}`;
            try {
                const erroBody = await resposta.json();
                const detalhe = erroBody.detail || erroBody;
                mensagemErro = `${detalhe.error_type || 'Erro'}: ${detalhe.error_message || detalhe.message || ''}`;
            } catch (e) {
                // Se não conseguir extrair JSON, usa mensagem padrão
            }
            document.getElementById('status').textContent = '❌ ' + mensagemErro;
            return;
        }

        // Extrai os dados da resposta
        const dados = await resposta.json();
        dadosCompletos = dados.rows || [];

        // Avisa se os dados foram truncados
        if (dados.truncated) {
            document.getElementById('status').textContent = 
                `⚠️ Mostrando primeiras ${dados.row_count} linhas (dados truncados).`;
        } else {
            document.getElementById('status').classList.add('hidden');
        }

        // Atualiza o dashboard com os dados carregados
        atualizarKPIs();
        atualizarGraficos();
        atualizarTabela();

    } catch (erro) {
        // Captura erros de conexão ou parsing
        console.error('Erro ao carregar dados:', erro);
        document.getElementById('status').textContent = 
            `❌ Erro ao conectar: ${erro.message}`;
    }
}

// ========================================
// ATUALIZAR KPIs (Indicadores-chave)
// ========================================
function atualizarKPIs() {
    if (dadosCompletos.length === 0) return;

    // Total de itens
    const totalItens = dadosCompletos.length;
    document.getElementById('kpi-total-itens').textContent = totalItens.toLocaleString('pt-BR');

    // Quantidade total em estoque
    const quantidadeTotal = dadosCompletos.reduce((sum, item) => sum + (parseFloat(item.quantidade) || 0), 0);
    document.getElementById('kpi-quantidade-total').textContent = quantidadeTotal.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

    // Valor total em estoque
    const valorTotal = dadosCompletos.reduce((sum, item) => sum + (parseFloat(item.valor_total) || 0), 0);
    document.getElementById('kpi-valor-total').textContent = 
        'R$ ' + valorTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // Itens com quantidade baixa (< 5 unidades)
    const itensBaixa = dadosCompletos.filter(item => parseFloat(item.quantidade) < 5).length;
    document.getElementById('kpi-itens-falta').textContent = itensBaixa.toLocaleString('pt-BR');
}

// ========================================
// ATUALIZAR GRÁFICOS
// ========================================
function atualizarGraficos() {
    if (dadosCompletos.length === 0) return;

    // Top 10 por quantidade
    const top10Quantidade = [...dadosCompletos]
        .sort((a, b) => parseFloat(b.quantidade) - parseFloat(a.quantidade))
        .slice(0, 10);

    // Top 10 por valor
    const top10Valor = [...dadosCompletos]
        .sort((a, b) => parseFloat(b.valor_total) - parseFloat(a.valor_total))
        .slice(0, 10);

    // Cores para os gráficos
    const cores = [
        '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6',
        '#EC4899', '#06B6D4', '#6366F1', '#F97316', '#14B8A6'
    ];

    // Gráfico de Quantidade
    const ctxQuantidade = document.getElementById('chartQuantidade').getContext('2d');
    if (graficoQuantidade) graficoQuantidade.destroy();
    graficoQuantidade = new Chart(ctxQuantidade, {
        type: 'bar',
        data: {
            labels: top10Quantidade.map(item => item.descricao || item.codigo).slice(0, 10),
            datasets: [{
                label: 'Quantidade (Un)',
                data: top10Quantidade.map(item => parseFloat(item.quantidade)),
                backgroundColor: cores,
                borderRadius: 6,
                borderSkipped: false
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
            indexAxis: 'y',
            plugins: {
                legend: { display: false }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: { font: { size: 12 } }
                },
                y: {
                    ticks: { font: { size: 11 } }
                }
            }
        }
    });

    // Gráfico de Valor
    const ctxValor = document.getElementById('chartValor').getContext('2d');
    if (graficoValor) graficoValor.destroy();
    graficoValor = new Chart(ctxValor, {
        type: 'bar',
        data: {
            labels: top10Valor.map(item => item.descricao || item.codigo).slice(0, 10),
            datasets: [{
                label: 'Valor Total (R$)',
                data: top10Valor.map(item => parseFloat(item.valor_total)),
                backgroundColor: cores,
                borderRadius: 6,
                borderSkipped: false
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
            indexAxis: 'y',
            plugins: {
                legend: { display: false }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: {
                        font: { size: 12 },
                        callback: function(value) {
                            return 'R$ ' + value.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
                        }
                    }
                },
                y: {
                    ticks: { font: { size: 11 } }
                }
            }
        }
    });
}

// ========================================
// ATUALIZAR TABELA DE ITENS
// ========================================
function atualizarTabela() {
    const tabelaBody = document.getElementById('tabela-itens');
    const infoTabela = document.getElementById('paginacao-info');

    if (dadosCompletos.length === 0) {
        tabelaBody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-gray-500">Nenhum item encontrado</td></tr>';
        infoTabela.textContent = 'Nenhum item em estoque';
        return;
    }

    // Monta as linhas da tabela
    let html = '';
    dadosCompletos.forEach((item, index) => {
        const valor_unit = parseFloat(item.valor_unitario) || 0;
        const valor_total = parseFloat(item.valor_total) || 0;
        const quantidade = parseFloat(item.quantidade) || 0;

        // Destaca itens com baixa quantidade
        const classeLinha = quantidade < 5 ? 'bg-orange-50' : '';

        html += `
            <tr class="${classeLinha} hover:bg-gray-50 transition">
                <td class="px-6 py-4 text-sm font-medium text-gray-900">${item.codigo || '-'}</td>
                <td class="px-6 py-4 text-sm text-gray-700">${item.descricao || '-'}</td>
                <td class="px-6 py-4 text-sm text-gray-600">${item.unidade || '-'}</td>
                <td class="px-6 py-4 text-sm text-right font-medium text-gray-900">${quantidade.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}</td>
                <td class="px-6 py-4 text-sm text-right text-gray-700">R$ ${valor_unit.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                <td class="px-6 py-4 text-sm text-right font-semibold text-gray-900">R$ ${valor_total.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
            </tr>
        `;
    });

    tabelaBody.innerHTML = html;
    infoTabela.textContent = `Mostrando ${dadosCompletos.length} itens em estoque`;
}

// ========================================
// APLICAR FILTROS
// ========================================
function aplicarFiltros() {
    const filtroProduto = document.getElementById('filtro-produto').value.toLowerCase().trim();
    const ordenacao = document.getElementById('ordenacao').value;

    // Filtra os dados
    let dadosFiltrados = [...dadosCompletos];

    if (filtroProduto) {
        dadosFiltrados = dadosFiltrados.filter(item => {
            const codigo = (item.codigo || '').toLowerCase();
            const descricao = (item.descricao || '').toLowerCase();
            return codigo.includes(filtroProduto) || descricao.includes(filtroProduto);
        });
    }

    // Ordena os dados
    if (ordenacao === 'quantidade') {
        dadosFiltrados.sort((a, b) => parseFloat(b.quantidade) - parseFloat(a.quantidade));
    } else if (ordenacao === 'valor') {
        dadosFiltrados.sort((a, b) => parseFloat(b.valor_total) - parseFloat(a.valor_total));
    } else {
        dadosFiltrados.sort((a, b) => (a.descricao || a.codigo).localeCompare(b.descricao || b.codigo));
    }

    // Substitui temporariamente os dados completos para atualização
    const backup = dadosCompletos;
    dadosCompletos = dadosFiltrados;
    atualizarTabela();
    atualizarKPIs();
    dadosCompletos = backup;
}

// ========================================
// INICIALIZAR DASHBOARD
// ========================================
window.addEventListener('DOMContentLoaded', () => {
    carregarDados();
});