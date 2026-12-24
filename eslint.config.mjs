import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // NFR-SEC-01, design §6.2, T-01-c: only the executor may ask a wallet to sign or send. The Anvil
  // executor is the local test chain's stand-in (ANVIL_RPC_URL is refused in production).
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/server/chain/executor.ts", "src/server/chain/anvilExecutor.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[property.name=/^(ethereum|solana|sendTransaction|sendRawTransaction|signTransaction|signMessage|signTypedData|sign7702Authorization|rpc)$/]",
          message: "Wallet RPC goes through src/server/chain/executor.ts only (NFR-SEC-01, design §6.2).",
        },
        {
          selector:
            "MemberExpression[computed=true][property.value=/^(ethereum|solana|sendTransaction|sendRawTransaction|signTransaction|signMessage|signTypedData|sign7702Authorization|rpc)$/]",
          message: "Wallet RPC goes through src/server/chain/executor.ts only (NFR-SEC-01, design §6.2).",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "viem/accounts", message: "The server never holds a wallet key (FR-WAL-01, NFR-SEC-01)." }],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Foundry build output and vendored libraries.
    "contracts/**",
    // Build output of the A2-06 test page.
    "test/live/user-sign/dist/**",
  ]),
]);

export default eslintConfig;
