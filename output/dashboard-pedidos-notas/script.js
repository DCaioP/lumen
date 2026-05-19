const apiUrl = "http://127.0.0.1:8000/api/relatorio-pedidos-notas";
const cardsContainer = document.getElementById("cards");
const detailsTable = document.getElementById("detailsTable");
const ultimaAtualizacao = document.getElementById("ultima-atualizacao");
const fornecedoresChartCtx = document.getElementById("fornecedoresChart");
const periodoChartCtx = document.getElementById("periodoChart");
let fornecedoresChart;
let periodoChart;

function formatMoney(value) {
    return new Intl.NumberFormat("pt-BR", {
        style: "currency",
        currency: "BRL",
        minimumFractionDigits: 2,
    }).format(value || 0);
}

function createCard(title, value, subtitle = "") {
    const card = document.createElement("div");
    card.className =
        "bg-white rounded-3xl shadow-sm p-6 border border-slate-200";
    card.innerHTML = `
        <div class="text-sm text-slate-500">${title}</div>
        <div class="mt-3 text-3xl font-semibold text-slate-900">${value}</div>
        <div class="mt-2 text-sm text-slate-500">${subtitle}</div>
    `;
    return card;
}

function renderCards(summary) {
    cardsContainer.innerHTML = "";
    cardsContainer.appendChild(
        createCard(
            "Total de pedidos",
            summary.total_pedidos,
            "Pedidos de compra registrados",
        ),
    );
    cardsContainer.appendChild(
        createCard(
            "Total de notas",
            summary.total_notas,
            "Notas de entrada registradas",
        ),
    );
    cardsContainer.appendChild(
        createCard(
            "Cobertura de notas",
            `${summary.percentual_cobertura}%`,
            "Proporção de notas por pedido",
        ),
    );
    cardsContainer.appendChild(
        createCard(
            "Valor total de pedidos",
            formatMoney(summary.total_valor_pedidos),
            "Base Protheus",
        ),
    );
}

function buildCharts(records) {
    const topFornecedores = [...records]
        .sort((a, b) => (b.valor_pedidos || 0) - (a.valor_pedidos || 0))
        .slice(0, 6);

    const fornecedorLabels = topFornecedores.map(
        (item) => item.fornecedor || "Sem fornecedor",
    );
    const fornecedorValues = topFornecedores.map((item) =>
        Number(item.valor_pedidos || 0),
    );

    const periodoMap = records.reduce((acc, item) => {
        const periodo = item.mes_periodo || "Sem período";
        if (!acc[periodo]) {
            acc[periodo] = { pedidos: 0, notas: 0 };
        }
        acc[periodo].pedidos += Number(item.pedidos_count || 0);
        acc[periodo].notas += Number(item.notas_count || 0);
        return acc;
    }, {});

    const periodos = Object.keys(periodoMap).sort();
    const pedidosSeries = periodos.map(
        (periodo) => periodoMap[periodo].pedidos,
    );
    const notasSeries = periodos.map((periodo) => periodoMap[periodo].notas);

    if (fornecedoresChart) fornecedoresChart.destroy();
    fornecedoresChart = new Chart(fornecedoresChartCtx, {
        type: "bar",
        data: {
            labels: fornecedorLabels,
            datasets: [
                {
                    label: "Valor de pedidos",
                    data: fornecedorValues,
                    backgroundColor: "rgba(56, 189, 248, 0.65)",
                    borderColor: "rgba(14, 165, 233, 1)",
                    borderWidth: 1,
                },
            ],
        },
        options: {
            responsive: true,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: { label: (ctx) => formatMoney(ctx.parsed.y) },
                },
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: (value) => formatMoney(value) },
                },
            },
        },
    });

    if (periodoChart) periodoChart.destroy();
    periodoChart = new Chart(periodoChartCtx, {
        type: "line",
        data: {
            labels: periodos,
            datasets: [
                {
                    label: "Pedidos",
                    data: pedidosSeries,
                    borderColor: "#2563eb",
                    backgroundColor: "rgba(37, 99, 235, 0.25)",
                    tension: 0.3,
                    fill: true,
                },
                {
                    label: "Notas",
                    data: notasSeries,
                    borderColor: "#16a34a",
                    backgroundColor: "rgba(16, 163, 84, 0.2)",
                    tension: 0.3,
                    fill: true,
                },
            ],
        },
        options: {
            responsive: true,
            plugins: {
                tooltip: { mode: "index", intersect: false },
            },
            interaction: { mode: "nearest", axis: "x", intersect: false },
            scales: {
                y: { beginAtZero: true, ticks: { precision: 0 } },
            },
        },
    });
}

function renderTable(records) {
    detailsTable.innerHTML = "";
    records.slice(0, 20).forEach((item) => {
        const row = document.createElement("tr");
        row.className = "hover:bg-slate-50";
        row.innerHTML = `
            <td class="px-4 py-3 text-slate-700">${item.mes_periodo || "N/A"}</td>
            <td class="px-4 py-3 text-slate-700">${item.fornecedor || "N/A"}</td>
            <td class="px-4 py-3 text-slate-700">${item.pedidos_count || 0}</td>
            <td class="px-4 py-3 text-slate-700">${item.notas_count || 0}</td>
            <td class="px-4 py-3 text-slate-700">${formatMoney(Number(item.valor_pedidos || 0))}</td>
            <td class="px-4 py-3 text-slate-700">${formatMoney(Number(item.valor_notas || 0))}</td>
        `;
        detailsTable.appendChild(row);
    });
}

async function loadData() {
    try {
        const response = await fetch(apiUrl);
        if (!response.ok) throw new Error("Falha ao buscar dados do backend");

        const data = await response.json();
        renderCards(data.summary);
        buildCharts(data.records);
        renderTable(data.records);
        ultimaAtualizacao.textContent = `Atualizado em ${new Date().toLocaleString("pt-BR")}`;
    } catch (error) {
        cardsContainer.innerHTML = `<div class="bg-red-50 border border-red-200 text-red-700 rounded-3xl p-6">Erro de carregamento: ${error.message}</div>`;
        console.error(error);
    }
}

loadData();
