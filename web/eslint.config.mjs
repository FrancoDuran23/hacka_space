import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // `interface X extends Y {}` is the declaration-merging form r3f needs.
      // Empty object types and empty interfaces with no superclass stay errors.
      "@typescript-eslint/no-empty-object-type": [
        "error",
        { allowInterfaces: "with-single-extends" },
      ],
    },
  },
  {
    // Vendored auth views read sessionStorage / location.search after hydration.
    // The initializer cannot do it: the server render has no storage, and reading
    // it during the client's first render mismatches the server HTML.
    files: [
      "components/auth/auth-result.tsx",
      "components/auth/reset-link-sent.tsx",
      "components/auth/verify-email.tsx",
    ],
    rules: {
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    // Consola 3D (react-three-fiber): muta objetos de three y estado de módulo
    // dentro de useFrame. Es el patrón de r3f; reescribirlo para el React Compiler
    // cambiaría el frame loop.
    files: ["components/scene/**", "components/hud/**", "components/Console.tsx"],
    rules: {
      "react-hooks/immutability": "off",
      "react-hooks/purity": "off",
      "react-hooks/refs": "off",
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "coverage/**", "next-env.d.ts"]),
]);

export default eslintConfig;
