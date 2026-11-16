// Prisma 7: Die Verbindung steht nicht mehr im Schema, sondern hier. Die CLI
// lädt .env nicht mehr selbst, deshalb dotenv (wie bisher nur .env, nicht
// .env.local). Im Container gibt es keine .env, dort setzt Coolify DATABASE_URL.
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: { url: env("DATABASE_URL") },
  migrations: { path: "prisma/migrations" },
});
