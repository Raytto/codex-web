# Natural live conversation

GPT-Live owns conversational turn timing and semantic interruptions. Browser energy detection reports listening activity after 80 ms. During an existing reply, sustained credible activity first pauses output reversibly; a caption can confirm a genuine correction, while sustained speech also forces a provisional media boundary without waiting for delayed captions. Short clicks never erase a reply. A short acknowledgment can reopen buffered audio, and a provisional false interruption explicitly resumes the unfinished thought after input drains, without requiring another caller request. New intent, a fresh answer, explicit stop, mute and physical replacement prevent stale recovery. Brief acknowledgment, coughs and thinking pauses can therefore continue without replaying a discarded response. The prompt allows sparse natural listening cues, gives corrections priority and asks the model to resume after yielding to unrelated sounds. Explicit requests such as “我还没说完” additionally steer a listening-only phase; a recognized explicit handover is released after captured input drains. This bounded phrase recognizer supplements the model and is not a general semantic classifier. The UI shows that it is waiting for the caller to finish. This is steerable model behavior, not deterministic semantic classification.

The render thread still enforces explicit stop, stale-call/epoch rejection, congestion limits and physical recovery. Explicit stop requires a new caller speech episode before the verified in-stream PCM boundary can reopen playback. A technical media delay asks for a concise continuation if the latest intent has not changed. Real connection replacement waits for fresh input and never repeats backend execution. Protocol v3 rejects incompatible old pages/worklets before paid connection or takeover.

The initial output buffer is 180 ms. Small underruns increase it gradually up to 500 ms, while natural phrase gaps reset it. Continuous idle silence does not fill this buffer. Browser AEC and noise suppression remain enabled; local reference correlation prevents speaker echo from becoming listening-state feedback. There is no local periodic acknowledgment sound or assistant-to-user transcript injection.

Conversation-owned prepared context and the original Agent remain authoritative. Checkpoint budgeting tokenizes each bounded component once, then verifies the final exact token count. Timing metadata no longer duplicates complete voice-message text. Genuine backend receipts may produce one brief acknowledgment, while verified current results retain the original delegation binding and use commentary. Active voice business work extends the ordinary inactivity grace; explicit stop, mute and newer intent still guard result playback.

Asking whether prior context is available or requesting a general recap does not itself request fresh file verification. Live should answer from the supplied briefing and state its limits. If Live nevertheless emits a delegation for a narrow availability/recap question and this conversation's own briefing is already loaded, the application consumes that question without creating backend work and returns a direct-reply cue. This does not advance the task revision or supersede pending results. Missing briefing, mixed execution/save requests, exact original transcripts and fresh retrieval still follow the original Agent route.

Caller activity epochs are separate from output recovery epochs. Short listening-only captions do not close a caller's continuing turn; substantive replies do. Original fragments, historical compatibility and explicit playback-uncertainty labels are preserved. New diagnostics distinguish caller activity, rendered output activity and delegation elapsed time. Render-thread PCM is evidence of software playback, not proof of physical speaker audibility or word-perfect delivery.

Official references (verified 2026-11-18):

- [GPT-Live prompting](https://developers.openai.com/api/docs/guides/live-prompting): backchannels, interruptions, patience and noise.
- [Managing Live sessions](https://developers.openai.com/api/docs/guides/live-conversations): full-duplex captions and session lifecycle.
- [Delegation](https://developers.openai.com/api/docs/guides/live-delegation): original IDs, thinking versus commentary.
- [Realtime VAD](https://developers.openai.com/api/docs/guides/realtime-vad): semantic VAD is a different API; do not add its fields to a Live session.

Production acceptance must use a fresh isolated conversation and actual model/audio playback. Compare stop-to-first-voice latency using the same inputs; distinguish the spoken content from transcript arrival. Exercise long explanations, pauses, backchannels, noise, changed intent, stop/mute, connection recovery, native result return and prepared context. Mobile CSS viewports do not establish physical iOS, Bluetooth, cellular, lock-screen or acoustic echo behavior.

## Live connection checks

Live calls are optional and separate from recorded speech. Use the [setup guide](SETUP_GUIDE.en.md) to select a compatible model and a secure WebSocket endpoint. Keep the key file outside the checkout and mount it read-only. Check that your selected proxy permits CONNECT to the endpoint and that both ends support 24 kHz mono PCM. If you use a managed proxy pair, test the fallback before relying on it. A connection failure does not authorize direct access.

持续通话和录音转写分别配置。按[安装指南](SETUP_GUIDE.zh-CN.md)选择兼容的模型与 WebSocket 服务。API 密钥文件放在仓库外并只读挂载。排查断连时检查代理的 CONNECT 权限、备用线路和音频格式。未配置通话时，仍可独立使用文字和已配置的录音转写。
