import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Mirror tsconfig paths ("@/*" -> "./*") so tests can import the same
    // aliases the Next.js app uses (e.g. lib/auth.tsx imports "@/lib/api").
    alias: { "@": path.resolve(__dirname, ".") },
  },
  test: {
    environment: "node",
    include: ["lib/**/*.test.{ts,tsx}"],
  },
});
