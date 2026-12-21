import { createSkillLibraryClient } from '../../api/modules/optimization/skill-library';

const library = createSkillLibraryClient();

export async function downloadSkillZip(projectId: string, name: string, version: number, signal: AbortSignal) {
  const archive = await library.download(projectId, name, version, signal);
  if (!signal.aborted) saveSkillZip(archive, name, 'v' + version);
}

export function saveSkillZip(archive: Blob, name: string, label: string) {
  const url = URL.createObjectURL(archive);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${name.replace(/[^\p{L}\p{N}._-]/gu, '_')}-${label}.zip`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
