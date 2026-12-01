import fs from "fs";
import path from "path";
import { JsonDB, Config } from "node-json-db";
import type { Order, Product, User } from "./types";

const DELIVERY_MS = 20_000;

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

type Shipment = {
  orderId: number;
  shippedAt: string;
};

const dataDir = path.join(__dirname, "..", "data");
fs.mkdirSync(dataDir, { recursive: true });

const db = new JsonDB(new Config(path.join(dataDir, "db"), true, true, "/"));

const users: User[] = [
  { id: 1, name: "Mathurin ", username: "Kimbembe", email: "mathurin@gmail.fr" },
  { id: 2, name: "Maturin Christ", username: "Kimbembe1", email: "mathurin1@gmail.fr" },
];

const products: Product[] = [
  { id: 1, name: "Cahier", stock: 5 },
  { id: 2, name: "Stylo", stock: 20 },
  { id: 3, name: "Sac", stock: 3 },
];

export async function initDb(): Promise<void> {
  if (!(await db.exists("/users"))) {
    await db.push("/users", users);
  }
  if (!(await db.exists("/products"))) {
    await db.push("/products", products);
  }
  if (!(await db.exists("/orders"))) {
    await db.push("/orders", []);
  }
  if (!(await db.exists("/nextOrderId"))) {
    await db.push("/nextOrderId", 1);
  }
  if (!(await db.exists("/shipments"))) {
    await db.push("/shipments", []);
  }
}

export async function listUsers(): Promise<User[]> {
  return db.getData("/users");
}

export async function listProducts(): Promise<Product[]> {
  return db.getData("/products");
}

export async function listOrders(): Promise<Order[]> {
  return db.getData("/orders");
}

export async function getOrder(id: number): Promise<Order | undefined> {
  const orders = await listOrders();
  return orders.find((order) => order.id === id);
}

export function deliveryDelayMs(): number {
  return DELIVERY_MS;
}

export async function createOrder(
  userId: number,
  productId: number,
  quantity: number
): Promise<{ order: Order; product: Product }> {
  const users = await listUsers();
  if (!users.some((user) => user.id === userId)) {
    throw new HttpError(404, "Client introuvable");
  }

  const products = await listProducts();
  const product = products.find((item) => item.id === productId);
  if (!product) {
    throw new HttpError(404, "Produit introuvable");
  }
  if (product.stock < quantity) {
    throw new HttpError(409, "Stock insuffisant");
  }

  const id = (await db.getData("/nextOrderId")) as number;
  const order: Order = {
    id,
    userId,
    productId,
    quantity,
    status: "preparing",
    createdAt: new Date().toISOString(),
  };

  product.stock -= quantity;
  const orders = await listOrders();
  orders.push(order);

  await db.push("/products", products, true);
  await db.push("/orders", orders, true);
  await db.push("/nextOrderId", id + 1, true);

  return { order: { ...order }, product: { ...product } };
}

export async function advanceOrder(id: number): Promise<{ order: Order; shippedAt?: string }> {
  const orders = await listOrders();
  const order = orders.find((item) => item.id === id);
  if (!order) {
    throw new HttpError(404, "Commande introuvable");
  }

  if (order.status === "preparing") {
    order.status = "shipped";
    const shippedAt = new Date().toISOString();
    await db.push("/orders", orders, true);
    await rememberShipment(id, shippedAt);
    return { order: { ...order }, shippedAt };
  }

  if (order.status === "shipped") {
    order.status = "delivered";
    await db.push("/orders", orders, true);
    await forgetShipment(id);
    return { order: { ...order } };
  }

  throw new HttpError(409, "Cette commande ne peut pas avancer");
}

export async function cancelOrder(id: number): Promise<{ order: Order; product: Product }> {
  const orders = await listOrders();
  const order = orders.find((item) => item.id === id);
  if (!order) {
    throw new HttpError(404, "Commande introuvable");
  }
  if (order.status !== "preparing") {
    throw new HttpError(409, "Cette commande ne peut plus être annulée");
  }

  const products = await listProducts();
  const product = products.find((item) => item.id === order.productId);
  if (!product) {
    throw new HttpError(404, "Produit introuvable");
  }

  product.stock += order.quantity;
  order.status = "cancelled";

  await db.push("/products", products, true);
  await db.push("/orders", orders, true);

  return { order: { ...order }, product: { ...product } };
}

export async function markDelivered(id: number): Promise<Order | undefined> {
  const orders = await listOrders();
  const order = orders.find((item) => item.id === id);
  if (!order || order.status !== "shipped") {
    await forgetShipment(id);
    return undefined;
  }

  order.status = "delivered";
  await db.push("/orders", orders, true);
  await forgetShipment(id);
  return { ...order };
}

export async function listPendingShipments(): Promise<Shipment[]> {
  const shipments = await getShipments();
  const orders = await listOrders();
  return shipments.filter((shipment) =>
    orders.some((order) => order.id === shipment.orderId && order.status === "shipped")
  );
}

async function getShipments(): Promise<Shipment[]> {
  return db.getData("/shipments");
}

async function rememberShipment(orderId: number, shippedAt: string): Promise<void> {
  const shipments = (await getShipments()).filter((item) => item.orderId !== orderId);
  shipments.push({ orderId, shippedAt });
  await db.push("/shipments", shipments, true);
}

async function forgetShipment(orderId: number): Promise<void> {
  const shipments = (await getShipments()).filter((item) => item.orderId !== orderId);
  await db.push("/shipments", shipments, true);
}
