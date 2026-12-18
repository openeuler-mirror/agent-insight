# 诊断 Skill 资源

每个内置 Skill 放在 `extensions/diagnosis/skills/<名称>/`，在本目录的 `registry.json` 按名称登记平台核查指令的相对入口；分析器从同名目录的 `SKILL.md` 读取完整诊断包。SOP、脚本、模式库和输出规范与 `SKILL.md` 一起交付。

`analyzers/` 只放平台分析器适配代码和平台专用桥接。适配器通过 `loadDiagnosisSkill()` 读取登记的 Skill；其实现摘要同时覆盖适配代码和 Skill 资源。业务任务、进度、取消、租约和模型绑定由 Core 持久化，Skill 包不保存跨请求状态。
