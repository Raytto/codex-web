# 远端结果补传 / Remote result delivery

**执行结束后，附件可能还在路上。** 先看会话中已收到的文件数，再检查原执行节点是否在线。保留节点的状态目录，尤其是 `result-delivery-v1`。恢复连接后查看补传进度，必要时点「重试回传」。这会重发已保存的结果，不会重复执行任务。

1. 使用兼容的网关和 Worker。双方必须协商支持结果补传，旧版本仍沿用原传输方式。升级前先处理未完成的传输。
2. 从 1.22.12 起，每轮只收集本轮输出目录中的交付物。源码修改保留在工程内。需要交付源码时，明确要求把选定文件复制到输出目录。
3. 补传中断时，核对原节点身份、磁盘余量、上传大小限制及反向代理超时。遇到限流先等待退避。按任务编号核对失败阶段、已传字节和错误码，排障时隐去授权头和文件正文。
4. 快照保留期为七天。到期或快照丢失后，先从原节点或备份找回文件。重新运行可能重复写入或发送，请先查明原任务结果。

## Recovering a result

Execution may finish before all attachments arrive. Check the file count, reconnect the original Worker and preserve its state directory across upgrades. Use **重试回传** to retry delivery of an existing snapshot. This does not execute the task again.

- A compatible gateway and Worker negotiate delivery support. Older peers retain the legacy path. Drain pending transfers before upgrading.
- Starting with 1.22.12, each turn collects deliverables from its own output directory. Project edits remain in the project. Request a copy of specific source files if you need them delivered.
- The Worker keeps snapshots under `result-delivery-v1` for up to seven days. The server checks the credential, job assignment and file hashes. If a transfer stalls, check the original device, free space, request limits and proxy timeouts. Allow backoff after rate limiting.
- Match the job ID, stage, transferred bytes and error code without sharing credentials or content. After expiry or loss of the snapshot, recover files from the original device or a backup. Verify any earlier side effects before running the task again.

[Worker setup](../remote-worker/README.md)
