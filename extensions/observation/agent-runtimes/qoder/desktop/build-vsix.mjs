/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * This component is licensed under MulanPSL-2.0.
 * See LICENSE in this directory for the full license text.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const integrationRoot = path.dirname(fileURLToPath(import.meta.url))
const repositoryRoot = path.resolve(integrationRoot, "../../../../..")
const defaultOutputRoot = path.join(integrationRoot, "build", "distributions")

function argumentValue(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function addBuffer(zip, entryName, content) {
  zip.set(entryName, Buffer.from(content))
}

function addFile(zip, entryName, sourcePath) {
  addBuffer(zip, entryName, fs.readFileSync(sourcePath))
}

function packageManifest(extensionPackage) {
  const engine = extensionPackage.engines?.vscode || "*"
  const repository = extensionPackage.repository?.url || ""
  const extensionKind = Array.isArray(extensionPackage.extensionKind)
    ? extensionPackage.extensionKind.join(",")
    : extensionPackage.extensionKind || ""
  const categories = Array.isArray(extensionPackage.categories)
    ? extensionPackage.categories.join(",")
    : extensionPackage.categories || ""

  return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xmlEscape(extensionPackage.name)}" Version="${xmlEscape(extensionPackage.version)}" Publisher="${xmlEscape(extensionPackage.publisher)}" />
    <DisplayName>${xmlEscape(extensionPackage.displayName)}</DisplayName>
    <Description xml:space="preserve">${xmlEscape(extensionPackage.description)}</Description>
    <Categories>${xmlEscape(categories)}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xmlEscape(engine)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${xmlEscape(extensionKind)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${xmlEscape(repository)}" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Repository" Value="${xmlEscape(repository)}" />
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free" />
    </Properties>
    <License>extension/LICENSE.txt</License>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
`
}

export function buildDesktopVsix(outputPath) {
  const extensionPackagePath = path.join(integrationRoot, "package.json")
  const extensionPackage = JSON.parse(fs.readFileSync(extensionPackagePath, "utf8"))
  const destination = path.resolve(
    outputPath || path.join(defaultOutputRoot, `agent-insight-qoder-desktop-${extensionPackage.version}.vsix`),
  )
  const zip = new Map()

  addBuffer(zip, "extension.vsixmanifest", packageManifest(extensionPackage))
  addBuffer(
    zip,
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="mjs" ContentType="application/javascript" />
  <Default Extension="txt" ContentType="text/plain" />
  <Default Extension="vsixmanifest" ContentType="text/xml" />
  <Override PartName="/extension/collector/LICENSE" ContentType="text/plain" />
  <Override PartName="/extension/LICENSE-MIT-Historical" ContentType="text/plain" />
</Types>
`,
  )
  addFile(zip, "extension/package.json", extensionPackagePath)
  addFile(zip, "extension/extension.js", path.join(integrationRoot, "extension.js"))
  addFile(zip, "extension/uninstall-watcher.mjs", path.join(integrationRoot, "uninstall-watcher.mjs"))
  addFile(zip, "extension/LICENSE.txt", path.join(integrationRoot, "LICENSE"))
  addFile(zip, "extension/collector/LICENSE", path.join(repositoryRoot, "LICENSE"))
  addFile(zip, "extension/LICENSE-MIT-Historical", path.join(repositoryRoot, "LICENSE-MIT-Historical"))

  for (const script of [
    "qoder_trace_collector.mjs",
    "qoder_uploader_client.mjs",
    "qoder_setup.mjs",
    "qoder_token_usage_env.mjs",
  ]) {
    addFile(zip, `extension/collector/${script}`, path.join(integrationRoot, "..", script))
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "qoder-desktop-vsix-"))
  const temporary = destination + "." + process.pid + ".tmp"
  try {
    for (const [name, data] of zip) {
      const entry = path.join(staging, name)
      fs.mkdirSync(path.dirname(entry), { recursive: true })
      fs.writeFileSync(entry, data)
    }
    execFileSync("python3", ["-I", "-B", "-c", `
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

source = Path(sys.argv[1])
with ZipFile(sys.argv[2], 'x') as archive:
    for name in sys.argv[3:]:
        archive.writestr(ZipInfo(name, (2000, 1, 1, 0, 0, 0)),
                         (source / name).read_bytes(), compress_type=ZIP_DEFLATED)
`, staging, temporary, ...zip.keys()], { stdio: ["ignore", "inherit", "inherit"], timeout: 15_000, killSignal: "SIGKILL" })
    fs.renameSync(temporary, destination)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
    fs.rmSync(temporary, { force: true })
  }
  return destination
}

if (process.argv.includes("--help")) {
  process.stdout.write("Usage: node build-vsix.mjs [--output <path>]\n")
} else if (
  process.argv[1]
  && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  process.stdout.write(`${buildDesktopVsix(argumentValue("--output"))}\n`)
}
