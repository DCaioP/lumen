const ctx = document.getElementById("vendasChart").getContext("2d");
new Chart(ctx, {
    type: "bar",
    data: {
        labels: ["Jan", "Fev", "Mar", "Abr"],
        datasets: [
            {
                label: "Vendas",
                data: [12000, 19000, 3000, 5000],
                backgroundColor: "rgba(54, 162, 235, 0.2)",
                borderColor: "rgba(54, 162, 235, 1)",
                borderWidth: 1,
            },
        ],
    },
});
