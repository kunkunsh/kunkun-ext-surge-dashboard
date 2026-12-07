import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = path.resolve(import.meta.dirname, "../..");
const requireKunkun = createRequire(
  path.join(rootDir, "integrations/kunkun/package.json"),
);

export default defineConfig({
  resolve: {
    alias: {
      "@surge-dashboard/contract": path.join(
        rootDir,
        "packages/contract/src/index.ts",
      ),
      "@surge-dashboard/core": path.join(rootDir, "packages/core/src/index.ts"),
      "@surge-dashboard/client/node": path.join(
        rootDir,
        "packages/client/src/node-transport.ts",
      ),
      "@surge-dashboard/client": path.join(
        rootDir,
        "packages/client/src/index.ts",
      ),
      "@surge-dashboard/web-ui": path.join(
        rootDir,
        "packages/web-ui/src/index.ts",
      ),
      react: path.join(rootDir, "apps/web/node_modules/react"),
      "react-dom": path.join(rootDir, "apps/web/node_modules/react-dom"),
      "@testing-library/react": path.join(
        rootDir,
        "apps/web/node_modules/@testing-library/react",
      ),
      "kkrpc/browser": requireKunkun.resolve("kkrpc/browser"),
      kkrpc: requireKunkun.resolve("kkrpc"),
      zod: path.join(rootDir, "packages/contract/node_modules/zod"),
      "lucide-react": path.join(
        rootDir,
        "packages/web-ui/node_modules/lucide-react",
      ),
    },
  },
  test: {
    environment: "jsdom",
    globals: false,
    include: [path.join(import.meta.dirname, "**/*.test.ts")],
  },
});
