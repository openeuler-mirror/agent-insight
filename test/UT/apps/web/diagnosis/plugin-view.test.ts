import assert from 'node:assert/strict';
import test from 'node:test';
import { structuredDiagnosisRunView, diagnosisDataProfile } from '../../../../../apps/web/src/lib/modules/diagnosis/plugin-view';
import type { DiagnosisRun } from '../../../../../apps/web/src/lib/api/modules/diagnosis/diagnosis';
test('report identity selects a data profile while all reports share one workbench',()=>{
 const report={type:'diagnosis-report',version:'2',renderer:'trace-diagnosis'};
 assert.equal(diagnosisDataProfile(report),'trace-diagnosis');
 assert.equal(diagnosisDataProfile({...report,version:'3'}),'generic');assert.equal(diagnosisDataProfile({...report,type:'different'}),'generic');
 const run={id:'diagnosis-run-example',state:'cancelled',evidence:[],protocol:{version:1,binding:{descriptor:{protocolVersion:1,ref:{key:'diagnosis',version:'2'},digest:'a'.repeat(64),title:{zh:'诊断',en:'Diagnosis'},requiredEvidence:['trace'],requiresModel:false,optionsSchema:{type:'object'},report}},input:{executionId:'execution',options:{anchors:[3]}},stages:[],events:[],artifacts:{draft:{artifact:{id:'a',revision:'1',digest:'d'},visibility:'final'}}}} as DiagnosisRun;
 const projected=structuredDiagnosisRunView(run);assert.equal(projected.diagnosisDetails?.status,'stopped');assert.equal(projected.diagnosisDetails?.executionId,'execution');assert.deepEqual(projected.diagnosisDetails?.anchors,[3]);assert.deepEqual(projected.diagnosisDetails?.artifacts,{});
 const generic={...run,protocol:{...run.protocol!,binding:{descriptor:{...run.protocol!.binding.descriptor,report:{...report,version:'3'}}}}};
 assert.equal(structuredDiagnosisRunView(generic),generic);
});
