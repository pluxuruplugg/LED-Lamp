import nextVitals from "eslint-config-next/core-web-vitals";

export default [
  ...nextVitals,
  {
    files: ["src/components/order-form.tsx"],
    // Existing hydration-only safety flag prevents native submission before JS is ready.
    // Preserve the approved form behavior; other Hooks rules remain enabled.
    rules: { "react-hooks/set-state-in-effect": "off" },
  },
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
];
