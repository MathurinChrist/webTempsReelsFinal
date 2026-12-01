import path from "path";
import express, { type Request, type Response } from "express";
import {
  advanceOrder,
  cancelOrder,
  createOrder,
  deliveryDelayMs,
  getOrder,
  HttpError,
  initDb,
  listOrders,
  listPendingShipments,
  listProducts,
  listUsers,
  markDelivered,
} from "./db";
import type { Order, StockChange } from "./types";

type SseEvent =
  | { id: number; name: "order"; orderId: number; data: Order }
  | { id: number; name: "stock"; orderId: number; data: StockChange };

type Client = {
  orderId: number;
  res: Response;
  heartbeat: NodeJS.Timeout;
};

const app = express();
const clients: Client[] = [];
const history: SseEvent[] = [];
const timers = new Map<number, NodeJS.Timeout>();

let lastEventId = 0;
let queue: Promise<void> = Promise.resolve();

app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/api/users", (_req, res) => {
  run(async () => {
    res.json(await listUsers());
  }, res);
});

app.get("/api/products", (_req, res) => {
  run(async () => {
    res.json(await listProducts());
  }, res);
});

app.get("/api/orders", (_req, res) => {
  run(async () => {
    res.json(await listOrders());
  }, res);
});

app.get("/api/orders/:id", (req, res) => {
  const id = routeId(req, res);
  if (id === null) return;
  run(async () => {
    const order = await getOrder(id);
    if (!order) {
      res.status(404).json({ error: "Commande introuvable" });
      return;
    }
    res.json(order);
  }, res);
});

app.post("/api/orders", (req, res) => {
  const parsed = readCreateBody(req.body);
  if (!parsed) {
    res.status(400).json({ error: "Champs manquants ou invalides" });
    return;
  }

  run(async () => {
    const { order, product } = await createOrder(parsed.userId, parsed.productId, parsed.quantity);
    publishStock(order.id, product.id, product.stock);
    publishOrder(order);
    res.status(201).json(order);
  }, res);
});

app.post("/api/orders/:id/advance", (req, res) => {
  const id = routeId(req, res);
  if (id === null) return;

  run(async () => {
    const { order, shippedAt } = await advanceOrder(id);
    if (shippedAt) {
      scheduleDelivery(order.id, shippedAt);
    } else {
      clearDelivery(order.id);
    }
    publishOrder(order);
    res.json(order);
  }, res);
});

app.post("/api/orders/:id/cancel", (req, res) => {
  const id = routeId(req, res);
  if (id === null) return;

  run(async () => {
    const { order, product } = await cancelOrder(id);
    clearDelivery(order.id);
    publishStock(order.id, product.id, product.stock);
    publishOrder(order);
    res.json(order);
  }, res);
});

app.get("/api/orders/:id/events", (req, res) => {
  const id = routeId(req, res);
  if (id === null) return;

  run(async () => {
    const order = await getOrder(id);
    if (!order) {
      res.status(404).json({ error: "Commande introuvable" });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write("retry: 5000\n\n");

    const lastHeader = req.header("last-event-id");
    let sawTerminal = false;
    if (lastHeader !== undefined && /^[0-9]+$/.test(lastHeader)) {
      sawTerminal = replay(res, id, Number(lastHeader));
    }

    const current = await getOrder(id);
    if (!current || sawTerminal || isTerminal(current)) {
      if (current && !sawTerminal && isTerminal(current)) {
        writeEvent(res, pushHistory({ id: 0, name: "order", orderId: current.id, data: { ...current } }));
      }
      res.end();
      return;
    }

    const client: Client = {
      orderId: id,
      res,
      heartbeat: setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          removeClient(client);
        }
      }, 15_000),
    };
    clients.push(client);
    console.log('test ici----------------------')
    console.log(`SSE commande ${id} : client connectéèèèèèèè (${clients.length})`);

    req.on("close", () => {
      removeClient(client);
      console.log(`SSE commande ${id} : client retiré (${clients.length})`);
    });
  }, res);
});

function run(task: () => Promise<void>, res?: Response): void {
  const next = async (): Promise<void> => {
    try {
      await task();
    } catch (error: unknown) {
      if (res) sendError(res, error);
      else console.error(error);
    }
  };
  queue = queue.then(next, next);
}

function sendError(res: Response, error: unknown): void {
  if (res.headersSent) return;
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "Erreur interne" });
}

function readCreateBody(body: unknown): { userId: number; productId: number; quantity: number } | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as { userId?: unknown; productId?: unknown; quantity?: unknown };
  const userId = positiveInt(record.userId);
  const productId = positiveInt(record.productId);
  const quantity = positiveInt(record.quantity);
  if (userId === null || productId === null || quantity === null) return undefined;
  return { userId, productId, quantity };
}

function positiveInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) return null;
  return value;
}

function routeId(req: Request, res: Response): number | null {
  const raw = req.params.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || !/^[1-9]\d*$/.test(value)) {
    res.status(400).json({ error: "Identifiant invalide" });
    return null;
  }
  return Number(value);
}

function publishOrder(order: Order): void {
  const event = pushHistory({ id: 0, name: "order", orderId: order.id, data: { ...order } });
  sendToOrder(event);
}

function publishStock(orderId: number, productId: number, stock: number): void {
  const event = pushHistory({
    id: 0,
    name: "stock",
    orderId,
    data: { orderId, productId, stock },
  });
  sendToOrder(event);
}

function pushHistory(event: SseEvent): SseEvent {
  lastEventId += 1;
  event.id = lastEventId;
  history.push(event);
  return event;
}

function sendToOrder(event: SseEvent): void {
  for (const client of [...clients]) {
    if (client.orderId !== event.orderId) continue;
    if (!writeEvent(client.res, event)) {
      removeClient(client);
      continue;
    }
    if (event.name === "order" && isTerminal(event.data)) {
      removeClient(client);
      client.res.end();
    }
  }
}

function replay(res: Response, orderId: number, lastId: number): boolean {
  let terminal = false;
  for (const event of history) {
    if (event.id <= lastId || event.orderId !== orderId) continue;
    writeEvent(res, event);
    if (event.name === "order" && isTerminal(event.data)) terminal = true;
  }
  return terminal;
}

function writeEvent(res: Response, event: SseEvent): boolean {
  try {
    res.write(
      `id: ${event.id}\nevent: ${event.name}\nretry: 5000\ndata: ${JSON.stringify(event.data)}\n\n`
    );
    return true;
  } catch {
    return false;
  }
}

function isTerminal(order: Order): boolean {
  return order.status === "delivered" || order.status === "cancelled";
}

function removeClient(client: Client): void {
  const index = clients.indexOf(client);
  if (index >= 0) clients.splice(index, 1);
  clearInterval(client.heartbeat);
}

function scheduleDelivery(orderId: number, shippedAt: string): void {
  clearDelivery(orderId);
  const due = new Date(shippedAt).getTime() + deliveryDelayMs();
  const wait = Math.max(0, due - Date.now());
  const timer = setTimeout(() => {
    timers.delete(orderId);
    run(async () => {
      const order = await markDelivered(orderId);
      if (!order) return;
      publishOrder(order);
      console.log(`Commande ${orderId} livrée automatiquement`);
    });
  }, wait);
  timers.set(orderId, timer);
}

function clearDelivery(orderId: number): void {
  const timer = timers.get(orderId);
  if (!timer) return;
  clearTimeout(timer);
  timers.delete(orderId);
}

async function resumeDeliveries(): Promise<void> {
  const pending = await listPendingShipments();
  for (const shipment of pending) {
    scheduleDelivery(shipment.orderId, shipment.shippedAt);
  }
}

async function main(): Promise<void> {
  await initDb();
  await resumeDeliveries();
  const server = app.listen(3000, () => {
    console.log("Serveur prêt sur http://localhost:3000");
  });
  server.requestTimeout = 0;
  server.headersTimeout = 0;
}

void main();
