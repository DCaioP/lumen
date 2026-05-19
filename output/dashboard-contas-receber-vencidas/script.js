// ===== Variáveis Globais =====
let dadosOriginais = []; // Armazena todos os dados carregados do banco
let graficoValor = null;  // Instância do gráfico de valor
let graficoQtd = null;    // Instância do gráfico de quantidade

// ===== Função Principal: Carregar Dados do Banco =====
async function carregarDados() {
    // Limpa status anterior
    document.getElementById('status').textContent = 'Carregando dados...';

    try {
        // Chamada ao endpoint da Lumen que executa SELECT no Protheus
        const resposta = await fetch('/api/data/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                source: 'protheus',
                query: `
                    SELECT 
                        e1.E1_NUM AS numero,
                        e1.E1_CLIENTE AS codigo_cliente,
                        a1.A1_NOME AS nome_cliente,
                        e1.E1_VALOR AS valor,
                        e1.E1_VENCTO AS data_vencimento,
                        TRUNC(SYSDATE - TO_DATE(e1.E1_VENCTO, 'YYYYMMDD')) AS dias_atraso
                    FROM SE1010 e1
                    INNER JOIN SA1010 a1 
                        ON e1.E1_FILIAL = a1.A1_FILIAL 
                        AND e1.E1_CLIENTE = a1.A1_COD
                    WHERE TO_DATE(e1.E1_VENCTO, 'YYYYMMDD') < TRUNC(SYSDATE)
                    AND e1.E1_SALDO > 0
                    ORDER BY dias_atraso DESC, e1.E1_VALOR DESC
                    FETCH FIRST 5000 ROWS ONLY
                `
            })
        });

        // Verifica se a requisição foi bem-sucedida
        if (!resposta.ok) {
            const erro = await resposta.json().catch(() => ({ message: 'Erro desconhecido' }));
            const mensagem = erro.detail?.error_message || erro.message || `HTTP ${resposta.status}`;
            document.getElementById('status').textContent = `Erro ao carregar dados: ${mensagem}`;
            console.error('Erro na API:', erro);
            return;
        }

        // Parse do JSON com os dados retornados
        const resultado = await resposta.json();
        dadosOriginais = resultado.rows || [];

        // Aviso se dados foram truncados
        if (resultado.truncated) {
            document.getElementById('status').textContent = 
                `⚠️ Mostrando os primeiros ${resultado.row_count} registros (há mais dados disponíveis).`;
        } else {
            document.getElementById('status').textContent = 
                `✓ Dados carregados: ${resultado.row_count} registros encontrados.`;
        }

        // Atualiza a interface com os dados
        atualizarDashboard();

        // Registra horário da última atualização
        const agora = new Date();
        document.getElementById('ultima-atualizacao').textContent = 
            agora.toLocaleTimeString('pt-BR');

    } catch (erro) {
        document.getElementById('status').textContent = `Erro de conexão: ${erro.message}`;
        console.error('Erro:', erro);
    }
}

// ===== Função: Agregar Dados por Cliente =====
function agruparPorCliente(dados, diasMinimoAtraso = 0) {
    // Filtra pelos dias mínimos de atraso
    const filtrados = dados.filter(row => parseInt(row.dias_atraso || 0) >= diasMinimoAtraso);

    // Agrupa por cliente usando um Map
    const grupos = new Map();

    filtrados.forEach(row => {
        const chave = row.codigo_cliente; // Usa código como chave única
        
        if (!grupos.has(chave)) {
            grupos.set(chave, {
                codigo: row.codigo_cliente,
                nome: row.nome_cliente || `Cliente ${row.codigo_cliente}`,
                totalValor: 0,
                totalTitulos: 0,
                diasMaiorAtraso: 0,
                diasSomaAtraso: 0
            });
        }

        const grupo = grupos.get(chave);
        grupo.totalValor += parseFloat(row.valor || 0);
        grupo.totalTitulos += 1;
        grupo.diasMaiorAtraso = Math.max(grupo.diasMaiorAtraso, parseInt(row.dias_atraso || 0));
        grupo.diasSomaAtraso += parseInt(row.dias_atraso || 0);
    });

    // Converte Map em array e calcula dias médios
    const resultado = Array.from(grupos.values()).map(g => ({
        ...g,
        diasMedio: Math.round(g.diasSomaAtraso / g.totalTitulos)
    }));

    // Ordena por valor total (descendente)
    return resultado.sort((a, b) => b.totalValor - a.totalValor);
}

// ===== Função: Atualizar Dashboard Completo =====
function atualizarDashboard() {
    // Obtém filtro selecionado
    const filtro = parseInt(document.getElementById('filtro-dias').value || 0);

    // Agrupa dados com filtro
    const clientesAgrupados = agruparPorCliente(dadosOriginais, filtro);

    // Atualiza KPIs
    atualizarKPIs(clientesAgrupados);

    // Atualiza gráficos
    atualizarGraficos(clientesAgrupados);

    // Atualiza tabela
    atualizarTabela(clientesAgrupados);
}

// ===== Função: Atualizar KPIs =====
function atualizarKPIs(clientes) {
    const totalValor = clientes.reduce((sum, c) => sum + c.totalValor, 0);
    const totalTitulos = clientes.reduce((sum, c) => sum + c.totalTitulos, 0);
    const totalClientes = clientes.length;
    const diasMedio = totalTitulos > 0 
        ? Math.round(clientes.reduce((sum, c) => sum + c.diasSomaAtraso, 0) / totalTitulos)
        : 0;

    // Formata valor em Real
    const formatador = new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL'
    });

    document.getElementById('kpi-valor').textContent = formatador.format(totalValor);
    document.getElementById('kpi-quantidade').textContent = totalTitulos.toString();
    document.getElementById('kpi-clientes').textContent = totalClientes.toString();
    document.getElementById('kpi-dias').textContent = `${diasMedio} dias`;
}

// ===== Função: Atualizar Gráficos =====
function atualizarGraficos(clientes) {
    // Pega top 10 clientes
    const top10 = clientes.slice(0, 10);

    const labels = top10.map(c => c.nome);
    const valoresValor = top10.map(c => c.totalValor);
    const valoresQtd = top10.map(c => c.totalTitulos);

    const corPrincipal = '#DC2626'; // Vermelho
    const corSecundaria = '#F97316'; // Laranja

    // ===== Gráfico 1: Valor Total =====
    const ctxValor = document.getElementById('grafico-valor').getContext('2d');
    
    // Destrói gráfico anterior se existir
    if (graficoValor) {
        graficoValor.destroy();
    }

    graficoValor = new Chart(ctxValor, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'Valor em Atraso (R$)',
                data: valoresValor,
                backgroundColor: corPrincipal,
                borderColor: corPrincipal,
                borderWidth: 1
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
                legend: { display: true }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: {
                        callback: function(value) {
                            return 'R$ ' + value.toLocaleString('pt-BR');
                        }
                    }
                }
            }
        }
    });

    // ===== Gráfico 2: Quantidade de Títulos =====
    const ctxQtd = document.getElementById('grafico-quantidade').getContext('2d');
    
    if (graficoQtd) {
        graficoQtd.destroy();
    }

    graficoQtd = new Chart(ctxQtd, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: 'Quantidade de Títulos',
                data: valoresQtd,
                backgroundColor: corSecundaria,
                borderColor: corSecundaria,
                borderWidth: 1
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
                legend: { display: true }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: {
                        stepSize: 1
                    }
                }
            }
        }
    });
}

// ===== Função: Atualizar Tabela =====
function atualizarTabela(clientes) {
    const tbody = document.getElementById('tabela-detalhes');
    tbody.innerHTML = ''; // Limpa tabela anterior

    if (clientes.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center py-4 text-gray-500">Nenhum cliente encontrado com o filtro selecionado.</td></tr>';
        return;
    }

    // Formata valor em Real
    const formatador = new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL'
    });

    clientes.forEach(cliente => {
        const tr = document.createElement('tr');
        tr.className = 'border-b hover:bg-gray-50';
        tr.innerHTML = `
            <td class="px-4 py-3 font-medium text-gray-800">${cliente.nome}</td>
            <td class="px-4 py-3 text-gray-700">${cliente.codigo}</td>
            <td class="px-4 py-3 text-right font-semibold text-red-600">${formatador.format(cliente.totalValor)}</td>
            <td class="px-4 py-3 text-center text-gray-700">${cliente.totalTitulos}</td>
            <td class="px-4 py-3 text-right text-gray-700">${cliente.diasMedio} dias</td>
        `;
        tbody.appendChild(tr);
    });
}

// ===== Event Listeners =====
// Carrega dados quando a página abre
window.addEventListener('DOMContentLoaded', carregarDados);

// Atualiza dashboard quando o filtro muda
document.getElementById('filtro-dias').addEventListener('change', atualizarDashboard);

// Opcional: Botão para atualizar dados manualmente (pode ser adicionado ao HTML)
// window.atualizarAgora = carregarDados;