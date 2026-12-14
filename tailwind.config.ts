import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        cobalt: "#2448DF",
        ink: "#152551",
        mint: "#C9F2DD",
        paper: "#F7F8FC",
      },
    },
  },
  plugins: [],
};

export default config;
