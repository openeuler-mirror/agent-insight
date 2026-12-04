import { createSkillLibraryClient } from '../api/skill-library';

const library = createSkillLibraryClient();

export async function downloadSkillZip(projectId: string, name: string, version: number, signal: AbortSignal) {
  const archive = await library.download(projectId, name, version, signal);
  if (signal.aborted) return;
  const url = URL.createObjectURL(archive);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${name.replace(/[^\p{L}\p{N}._-]/gu, '_')}-v${version}.zip`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
