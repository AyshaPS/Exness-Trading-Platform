import express from "express";
import cors from "cors";
import v1routes from "./routes";
import { WebSocketServer } from "ws";

const app = express();
app.use(cors());
app.use(express.json());

const httpserver = app.listen(3000)
const wss = new WebSocketServer({server : httpserver});
wss.on("connection", (ws) => {
    const interval = setInterval(() => {
        const price_updates = [
            {
                symbol: "BTC",
                buyPrice: 1002000000,
                sellPrice: 1000000000,
                decimals: 4,
            },
            {
                symbol: "SOL",
                buyPrice: 2000000,
                sellPrice: 1900000,
                decimals: 4,
            },
        ];

        ws.send(JSON.stringify({ price_updates }));
    }, 5000);

    ws.on("close", () => {
        clearInterval(interval);
    });
});

app.use("/api/v1",v1routes);

