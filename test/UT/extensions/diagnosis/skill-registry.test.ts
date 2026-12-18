import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadDiagnosisSkill } from '../../../../extensions/diagnosis/skills';

test('the diagnosis adapter loads its registered Skill from the module skills directory',()=>{
  const skill=loadDiagnosisSkill('diagnosis');
  assert.match(skill.directory.replaceAll('\\','/'),/extensions\/diagnosis\/skills\/diagnosis$/);
  assert.match(skill.content,/diagnosis/);
  assert.throws(()=>loadDiagnosisSkill('missing'));
});

test('a future Skill can be registered independently of an analyzer factory',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'diagnosis-skill-registry-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'future-analysis'));
  await writeFile(join(dir,'future-analysis','SKILL.md'),'# Future diagnosis');
  const registry=join(dir,'registry.json');
  await writeFile(registry,JSON.stringify({'future-analysis':'SKILL.md'}));
  assert.equal(loadDiagnosisSkill('future-analysis',registry).content,'# Future diagnosis');
  for(const entries of [{'future-analysis':'../outside/SKILL.md'},{'../future-analysis':'SKILL.md'}]) {
    await writeFile(registry,JSON.stringify(entries));assert.throws(()=>loadDiagnosisSkill('future-analysis',registry));
  }
});
