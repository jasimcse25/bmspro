import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  darkMode: ["class"],
  plugins: [],
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: "#f59e0b",
          foreground: "#0b0f14",
        },
        background: "#0b0f14",
        border: "#1f2a37",
        card: "#111827",
        foreground: "#e5e7eb",
        muted: "#6b7280",
        panel: "#0f172a",
        primary: {
          DEFAULT: "#0ea5e9",
          foreground: "#ffffff",
        },
      },
      fontFamily: {
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
      },
    },
  },
};

export default config;
