import assert from "node:assert/strict";
import test from "node:test";
import { buildAgentTurnPrompt, buildHostThreadInstructions, buildTenantProjectThreadInstructions } from "../server/agent-context.js";
import { remoteThreadInstructions } from "../remote-worker/src/agent-context.js";

test("host, tenant, turn-level fallback and sparse Worker share the web delivery contract", () => {
  const prompts = [buildHostThreadInstructions(), buildTenantProjectThreadInstructions(),
    buildAgentTurnPrompt({ userPrompt: "test", attachments: [], managedWebDelivery: true }), remoteThreadInstructions()];
  const contracts = prompts.map(prompt => prompt.split("\n").find(line => line.startsWith("HTML 交付展示类型：")));
  assert.ok(contracts[0]);
  for (const contract of contracts) assert.equal(contract, contracts[0]);
  // Protocol and security constraints must survive prose reductions.
  for (const rule of [/reader/, /web/, /5 MiB/, /data URL/, /CWW_OUTPUTS_DIR/, /\.pp-agent\.json/,
    /完整 SHA-256/, /默认私有/, /a\/area href.*#页内锚点/, /外部 API\/资源/, /localStorage/,
    /用户点击.*window\.ppAgent\.exportFile/, /json\/csv\/txt.*UTF-8.*1 MiB/, /平台确认下载/,
    /真实按钮验证/, /声明文件不作附件链接/]) assert.match(contracts[0]!, rule);
});
