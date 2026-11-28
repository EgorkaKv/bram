import js from "@eslint/js";
import tseslint from "typescript-eslint";
import solid from "eslint-plugin-solid/configs/typescript";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/target/**", "apps/desktop/src-tauri/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/ui/**/*.{ts,tsx}"],
    ...solid,
  },
  {
    // Service worker PWA (docs/design/mobile.md): обычный JS в своём окружении.
    files: ["apps/ui/public/sw.js"],
    languageOptions: {
      globals: Object.fromEntries(
        ["self", "caches", "fetch", "location", "setTimeout", "Response", "URL", "Promise"].map((g) => [g, "readonly"]),
      ),
    },
  },
);
