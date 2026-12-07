/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // scripts/ 与 test/ 里存在按上游签名必须保留的参数、以及解构剔除字段的写法，
    // 统一用下划线前缀标记“有意不使用”，避免它们被当成遗留死代码。
    files: ["scripts/**", "test/**"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // docs/ 下随文档一起发布的第三方压缩产物（mermaid.min.js 等）：
    // 它们不是本仓源码，lint 会产出上万条误报，把真实问题全部淹没。
    "docs/**/vendor/**",
    // packages/project-config/yaml.cjs 是 js-yaml 的 minified UMD 产物（同目录附 YAML-LICENSE），
    // 不是本仓源码，对压缩代码 lint 只会产出上百条误报，把真实问题淹没。
    "packages/project-config/yaml.cjs",
  ]),
]);

export default eslintConfig;
