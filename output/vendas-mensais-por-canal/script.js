// Variáveis globais para armazenar os gráficos
let chartReceitaCanal = null;
let chartTicketCanal = null;
let chartMesaMes = null;

// Formata um valor numérico como moeda em Real
function formatarMoeda(valor) {
    return new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(valor);
}

// Formata um valor numérico com separador de milhar
function formatarNumero(valor) {
    return new Intl.NumberFormat('pt-BR', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
    }).format(valor);
}

// Função principal de carregamento de dados
async function carregarDados() {
    const btnCarregar = document.getElementById('btnCarregar');
    const status = document.getElementById('status');
    
    btnCarregar.disabled = true;
    btnCarregar.textContent = 'Carregando...';
    status.textContent = 'Buscando dados do servidor...';
    
    try {
        // Query 1: Receita e quantidade por canal e mês
        const respVendas = await fetch('/api/data/query', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                source: 'protheus',
                query: `
                    SELECT 
                        SUBSTR(F2_DOC, 1, 1) AS canal_codigo,
                        CASE 
                            WHEN SUBSTR(F2_DOC, 1, 1) = '1' THEN 'Vendas Diretas'
                            WHEN SUBSTR(F2_DOC, 1, 1) = '2' THEN 'E-commerce'
                            WHEN SUBSTR(F2_DOC, 1, 1) = '3' THEN 'Revendedores'
                            WHEN SUBSTR(F2_DOC, 1, 1) = '4' THEN 'Marketplace'
                            ELSE 'Outros'
                        END AS canal,
                        SUBSTR(F2_EMISSAO, 1, 6) AS mes_ano,
                        COUNT(*) AS quantidade_notas,
                        SUM(F2_VALBRUT) AS receita_bruta,
                        SUM(F2_VALBRUT) * 0.88 AS receita_liquida
                    FROM SF2010
                    WHERE D_E_L_E_T_ = ' '
                      AND F2_EMISSAO >= TO_CHAR(ADD_MONTHS(SYSDATE, -12), 'YYYYMMDD')
                    GROUP BY SUBSTR(F2_DOC, 1, 1), 
                             SUBSTR(F2_EMISSAO, 1, 6),
                             CASE 
                                WHEN SUBSTR(F2_DOC, 1, 1) = '1' THEN 'Vendas Diretas'
                                WHEN SUBSTR(F2_DOC, 1, 1) = '2' THEN 'E-commerce'
                                WHEN SUBSTR(F2_DOC, 1, 1) = '3' THEN 'Revendedores'
                                WHEN SUBSTR(F2_DOC, 1, 1) = '4' THEN 'Marketplace'
                                ELSE 'Outros'
                            END
                    ORDER BY mes_ano DESC, receita_liquida DESC
                    FETCH FIRST 100 ROWS ONLY
                `
            })
        });

        if (!respVendas.ok) {
            const erro = await respVendas.json().catch(() => ({message: 'Erro desconhecido'}));
            throw new Error(erro.error_message || erro.message || 'Erro ao carregar vendas');
        }

        const vendas = await respVendas.json();
        
        if (vendas.rows.length === 0) {
            status.textContent = 'Nenhum dado encontrado no período';
            btnCarregar.disabled = false;
            btnCarregar.textContent = 'Carregar Dados';
            return;
        }

        // Processa dados
        processarDados(vendas.rows);
        status.textContent = `Dados carregados com sucesso (${vendas.row_count} registros)`;
        
    } catch (erro) {
        console.error('Erro ao carregar dados:', erro);
        status.textContent = `Erro: ${erro.message}`;
        alert(`Erro ao carregar dados:\n${erro.message}`);
    } finally {
        btnCarregar.disabled = false;
        btnCarregar.textContent = 'Carregar Dados';
    }
}

// Processa e exibe os dados
function processarDados(dados) {
    // Agrupa dados por mês mais recente e por canal
    const mesesUnicos = [...new Set(dados.map(d => d.mes_ano))].sort().reverse();
    const mesMaisRecente = mesesUnicos[0];
    const mesAnterior = mesesUnicos.length > 1 ? mesesUnicos[1] : null;

    // Filtra dados do mês mais recente
    const dadosMesAtual = dados.filter(d => d.mes_ano === mesMaisRecente);
    const dadosMesAnterior = mesAnterior ? dados.filter(d => d.mes_ano === mesAnterior) : [];

    // Calcula KPIs
    const receitaTotalAtual = dadosMesAtual.reduce((sum, d) => sum + parseFloat(d.receita_liquida || 0), 0);
    const receitaTotalAnterior = dadosMesAnterior.reduce((sum, d) => sum + parseFloat(d.receita_liquida || 0), 0);
    const notasTotalAtual = dadosMesAtual.reduce((sum, d) => sum + parseInt(d.quantidade_notas || 0), 0);
    const ticketMedioAtual = notasTotalAtual > 0 ? receitaTotalAtual / notasTotalAtual : 0;
    const ticketMedioAnterior = dadosMesAnterior.reduce((sum, d) => sum + parseInt(d.quantidade_notas || 0), 0);
    const ticketMedioAnteriorCalc = ticketMedioAnterior > 0 ? receitaTotalAnterior / ticketMedioAnterior : 0;
    const variacaoReceita = receitaTotalAnterior > 0 ? ((receitaTotalAtual - receitaTotalAnterior) / receitaTotalAnterior * 100) : 0;
    const variacaoTicket = ticketMedioAnteriorCalc > 0 ? ((ticketMedioAtual - ticketMedioAnteriorCalc) / ticketMedioAnteriorCalc * 100) : 0;

    // Atualiza KPI cards
    document.getElementById('kpiReceitaTotal').textContent = formatarMoeda(receitaTotalAtual);
    document.getElementById('kpiReceitaMomGrowth').innerHTML = `
        ${variacaoReceita >= 0 ? '↑' : '↓'} ${Math.abs(variacaoReceita).toFixed(1)}%
    `;
    document.getElementById('kpiReceitaMomGrowth').className = variacaoReceita >= 0 ? 'text-xs text-green-600 mt-2' : 'text-xs text-red-600 mt-2';
    document.getElementById('kpiTicketMedio').textContent = formatarMoeda(ticketMedioAtual);
    document.getElementById('kpiTicketMomGrowth').innerHTML = `
        ${variacaoTicket >= 0 ? '↑' : '↓'} ${Math.abs(variacaoTicket).toFixed(1)}%
    `;
    document.getElementById('kpiTicketMomGrowth').className = variacaoTicket >= 0 ? 'text-xs text-green-600 mt-2' : 'text-xs text-red-600 mt-2';
    document.getElementById('kpiCanaisAtivos').textContent = formatarNumero(dadosMesAtual.length);
    document.getElementById('kpiNotasEmitidas').textContent = formatarNumero(notasTotalAtual);

    // Prepara dados para gráficos
    const canais = dadosMesAtual.map(d => d.canal);
    const receitas = dadosMesAtual.map(d => parseFloat(d.receita_liquida || 0));
    const tickets = dadosMesAtual.map(d => parseFloat(d.receita_liquida || 0) / parseInt(d.quantidade_notas || 1));

    // Gráfico de receita por canal (barras)
    atualizarGraficoReceitaCanal(canais, receitas);

    // Gráfico de ticket médio por canal (pizza)
    atualizarGraficoTicketCanal(canais, tickets);

    // Gráfico mês-a-mês (linha)
    atualizarGraficoMesaMes(dados);

    // Atualiza tabela
    atualizarTabela(dadosMesAtual, receitaTotalAtual);
}

// Atualiza gráfico de receita por canal
function atualizarGraficoReceitaCanal(canais, receitas) {
    const ctx = document.getElementById('chartReceitaCanal').getContext('2d');
    
    if (chartReceitaCanal) {
        chartReceitaCanal.destroy();
    }

    chartReceitaCanal = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: canais,
            datasets: [{
                label: 'Receita Líquida (R$)',
                data: receitas,
                backgroundColor: [
                    'rgba(59, 130, 246, 0.8)',
                    'rgba(16, 185, 129, 0.8)',
                    'rgba(245, 158, 11, 0.8)',
                    'rgba(239, 68, 68, 0.8)',
                    'rgba(168, 85, 247, 0.8)'
                ],
                borderColor: [
                    'rgb(59, 130, 246)',
                    'rgb(16, 185, 129)',
                    'rgb(245, 158, 11)',
                    'rgb(239, 68, 68)',
                    'rgb(168, 85, 247)'
                ],
                borderWidth: 1,
                borderRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
                legend: {
                    display: false
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: {
                        callback: function(value) {
                            return 'R$ ' + (value / 1000).toFixed(0) + 'k';
                        }
                    }
                }
            }
        }
    });
}

// Atualiza gráfico de ticket médio por canal
function atualizarGraficoTicketCanal(canais, tickets) {
    const ctx = document.getElementById('chartTicketCanal').getContext('2d');
    
    if (chartTicketCanal) {
        chartTicketCanal.destroy();
    }

    chartTicketCanal = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: canais,
            datasets: [{
                label: 'Ticket Médio (R$)',
                data: tickets,
                backgroundColor: [
                    'rgba(59, 130, 246, 0.8)',
                    'rgba(16, 185, 129, 0.8)',
                    'rgba(245, 158, 11, 0.8)',
                    'rgba(239, 68, 68, 0.8)',
                    'rgba(168, 85, 247, 0.8)'
                ],
                borderColor: 'rgba(255, 255, 255, 1)',
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
                legend: {
                    position: 'bottom'
                },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            return 'R$ ' + context.parsed.toFixed(2);
                        }
                    }
                }
            }
        }
    });
}

// Atualiza gráfico mês-a-mês
function atualizarGraficoMesaMes(dados) {
    // Agrupa por mês
    const porMes = {};
    dados.forEach(d => {
        const mes = d.mes_ano;
        if (!porMes[mes]) {
            porMes[mes] = 0;
        }
        porMes[mes] += parseFloat(d.receita_liquida || 0);
    });

    const meses = Object.keys(porMes).sort();
    const receitas = meses.map(m => porMes[m]);

    const ctx = document.getElementById('chartMesaMes').getContext('2d');
    
    if (chartMesaMes) {
        chartMesaMes.destroy();
    }

    chartMesaMes = new Chart(ctx, {
        type: 'line',
        data: {
            labels: meses.map(m => `${m.substring(4)}/${m.substring(0, 4)}`),
            datasets: [{
                label: 'Receita Líquida (R$)',
                data: receitas,
                borderColor: 'rgb(59, 130, 246)',
                backgroundColor: 'rgba(59, 130, 246, 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.4,
                pointBackgroundColor: 'rgb(59, 130, 246)',
                pointBorderColor: '#fff',
                pointBorderWidth: 2,
                pointRadius: 5,
                pointHoverRadius: 7
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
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
                        callback: function(value) {
                            return 'R$ ' + (value / 1000).toFixed(0) + 'k';
                        }
                    }
                }
            }
        }
    });
}

// Atualiza tabela de detalhes
function atualizarTabela(dados, receitaTotal) {
    const tbody = document.getElementById('tableBody');
    tbody.innerHTML = '';

    dados.forEach(linha => {
        const ticket = parseFloat(linha.receita_liquida || 0) / parseInt(linha.quantidade_notas || 1);
        const percentual = (parseFloat(linha.receita_liquida || 0) / receitaTotal * 100);
        
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-gray-50';
        tr.innerHTML = `
            <td class="px-6 py-4 font-medium text-gray-900">${linha.canal}</td>
            <td class="px-6 py-4 text-right text-gray-900">${formatarMoeda(parseFloat(linha.receita_liquida || 0))}</td>
            <td class="px-6 py-4 text-right text-gray-900">${formatarMoeda(ticket)}</td>
            <td class="px-6 py-4 text-right text-gray-600">${formatarNumero(parseInt(linha.quantidade_notas || 0))}</td>
            <td class="px-6 py-4 text-right text-gray-600">${percentual.toFixed(1)}%</td>
        `;
        tbody.appendChild(tr);
    });
}

// Event listener para botão de carregamento
document.getElementById('btnCarregar').addEventListener('click', carregarDados);

// Carrega dados automaticamente ao abrir a página
window.addEventListener('load', () => {
    setTimeout(() => {
        carregarDados();
    }, 500);
});