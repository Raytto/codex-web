import { ClaudeAccountList, ClaudeLoginFlow, useClaudeAccounts } from './claude-account-panel';
import { instance } from "./instance";
import { CodexAutoResetHistory } from "./codex-auto-reset-history";
import { CodexResetCreditDetails } from "./codex-reset-credits";
import { GeminiAccountList, GeminiLoginFlow, useGeminiAccounts } from "./gemini-account-panel";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, LoaderCircle, Monitor, Plus, RefreshCw, Server, ShieldCheck, Trash2, UserRound, X } from "lucide-react";
import { api, type CodexAccount, type CodexAccountLogin, type CodexAccountsState, type Executor } from "./api";

const SERVER_EXECUTOR_ID = "local-host";

export function CodexAccountDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<CodexAccountsState | null>(null);
  const [executors, setExecutors] = useState<Executor[]>([]);
  const [executorId, setExecutorId] = useState(SERVER_EXECUTOR_ID);
  const [login, setLogin] = useState<CodexAccountLogin | null>(null);
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [accountType, setAccountType] = useState<"codex" | "gemini" | "claude">("codex");
  const accountTypeSelect = useRef<HTMLSelectElement>(null);
  const gemini = useGeminiAccounts(executorId, () => setAdding(false));
  const claude = useClaudeAccounts(executorId, () => setAdding(false));
  useEffect(() => { if (adding) accountTypeSelect.current?.focus(); }, [adding]);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [refreshingUsage, setRefreshingUsage] = useState(false);
  const selectedMachine = useRef(SERVER_EXECUTOR_ID);
  const refreshInFlight = useRef<string | null>(null);
  const mounted = useRef(true);
  const consuming = useRef(false);
  const usageGeneration = useRef(0);
  const resetAttempts = useRef(new Map<string, string>());
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const refreshUsage = useCallback(async (targetExecutorId: string) => {
    if (consuming.current || refreshInFlight.current === targetExecutorId) return;
    const generation = usageGeneration.current;
    refreshInFlight.current = targetExecutorId;
    setRefreshingUsage(true);
    try {
      const result = await api.refreshCodexAccountUsage(targetExecutorId);
      if (generation === usageGeneration.current && !consuming.current && mounted.current && selectedMachine.current === targetExecutorId) { setState(result); setError(""); }
    } catch (reason) {
      if (generation === usageGeneration.current && mounted.current && selectedMachine.current === targetExecutorId) setError(reason instanceof Error ? reason.message : "账号用量刷新失败");
    } finally {
      if (refreshInFlight.current === targetExecutorId) refreshInFlight.current = null;
      if (mounted.current && selectedMachine.current === targetExecutorId) setRefreshingUsage(false);
    }
  }, []);
  const closeButton = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (targetExecutorId: string) => {
    if (consuming.current) return false;
    const generation = usageGeneration.current;
    try {
      setError("");
      const result = await api.codexAccounts(targetExecutorId);
      if (generation === usageGeneration.current && !consuming.current && mounted.current && selectedMachine.current === targetExecutorId) setState(result);
      return true;
    } catch (reason) {
      if (generation === usageGeneration.current && mounted.current && selectedMachine.current === targetExecutorId) setError(reason instanceof Error ? reason.message : "账号列表读取失败");
      return false;
    }
  }, []);

  useEffect(() => {
    void api.executors().then(({ executors: available }) => {
      setExecutors(available.filter((executor) => executor.kind !== "tenant_container"));
      const initial = available.find((executor) => executor.id === SERVER_EXECUTOR_ID) ?? available[0];
      if (initial && mounted.current) { selectedMachine.current = initial.id; setExecutorId(initial.id); void load(initial.id).then((loaded) => { if (loaded) void refreshUsage(initial.id); }); }
    }).catch((reason) => setError(reason instanceof Error ? reason.message : "执行机器读取失败"));
    closeButton.current?.focus();
  }, [load, refreshUsage]);

  useEffect(() => {
    if (!login || !["starting", "waiting_for_user"].includes(login.status)) return;
    const timer = window.setInterval(() => {
      void api.codexAccountLoginStatus(executorId, login.id).then(({ login: current }) => {
        setLogin(current);
        if (current.status === "succeeded") {
          setNotice(`${current.account?.label ?? "Codex 账号"} 已添加，可在当前机器切换使用。`);
          setAdding(false);
          void load(executorId);
        }
      }).catch((reason) => setError(reason instanceof Error ? reason.message : "登录状态读取失败"));
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [executorId, load, login]);

  useEffect(() => {
    const changed = (event: Event) => {
      const target = (event as CustomEvent<{ executorId?: string }>).detail?.executorId;
      if (target === executorId) void load(executorId);
    };
    window.addEventListener("codex-web-executor-quota-changed", changed);
    return () => window.removeEventListener("codex-web-executor-quota-changed", changed);
  }, [executorId, load]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void refreshUsage(executorId); };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [executorId, refreshUsage]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function close() {
    if (login && ["starting", "waiting_for_user"].includes(login.status)) {
      try { await api.cancelCodexAccountLogin(executorId, login.id); } catch { /* Server expiry also cleans the isolated login home. */ }
    }
    await gemini.cancel();
    await claude.cancel();
    onClose();
  }

  async function beginLogin() {
    setError("");
    setNotice("");
    setCopied(false);
    setBusyId("login");
    try {
      const result = await api.beginCodexAccountLogin(executorId, label.trim());
      setLogin(result.login);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "登录验证无法发起");
    } finally {
      setBusyId("");
    }
  }

  async function cancelLogin() {
    if (!login) return;
    setBusyId("cancel-login");
    try {
      setLogin((await api.cancelCodexAccountLogin(executorId, login.id)).login);
      setAdding(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "登录验证取消失败");
    } finally {
      setBusyId("");
    }
  }

  async function activate(account: CodexAccount) {
    if (account.active || !window.confirm(`确定把“${account.label}”切换为 ${selectedExecutor?.machineName ?? "当前机器"} 的 Codex 账号吗？\n\n之后启动的新任务会使用它；正在执行的任务存在时系统会安全拒绝切换。`)) return;
    setBusyId(account.id);
    setError("");
    setNotice("");
    try {
      setState(await api.activateCodexAccount(executorId, account.id));
      setNotice(`已切换到 ${account.label}，之后由当前机器启动的 Codex 任务将使用此账号。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "账号切换失败");
    } finally {
      setBusyId("");
    }
  }

  async function consumeReset(account: CodexAccount) {
    if (consuming.current) return;
    const storageKey = `codex-web-reset-attempt:${executorId}:${account.id}`;
    let attemptId = resetAttempts.current.get(storageKey);
    try { attemptId ||= localStorage.getItem(storageKey) ?? undefined; } catch { /* Memory fallback. */ }
    if (!attemptId && !window.confirm(`为“${account.label}”使用 1 张重置卡？\n\n将重新查询并使用最早到期的一张；没有到期限制的卡排在最后。`)) return;
    attemptId ||= crypto.randomUUID();
    resetAttempts.current.set(storageKey, attemptId);
    try { localStorage.setItem(storageKey, attemptId); } catch { /* The owning machine also persists unresolved attempts. */ }
    consuming.current = true;
    usageGeneration.current += 1;
    setBusyId(`reset:${account.id}`); setError(""); setNotice("");
    try {
      const result = await api.consumeCodexResetCredit(executorId, account.id, attemptId);
      resetAttempts.current.delete(storageKey);
      try { localStorage.removeItem(storageKey); } catch {}
      if (mounted.current) {
        const messages = { reset: "已使用 1 张最早到期的重置卡。", alreadyRedeemed: "已确认这次重置成功，没有重复使用重置卡。", nothingToReset: "当前没有可重置的额度窗口。", noCredit: "当前没有可用的重置卡。", notDue: "到期卡已变化或过期，未自动使用重置卡。" };
        setNotice(messages[result.outcome] + (result.refreshed ? "额度和重置卡信息已更新。" : "最新额度暂未取得，请稍后刷新。"));
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "重置结果未确认。";
      const busy = message.includes("此账号正在使用重置卡");
      if (busy) {
        resetAttempts.current.delete(storageKey);
        try { localStorage.removeItem(storageKey); } catch {}
      }
      if (mounted.current) setError(message + (busy ? "" : " 再次点击将核对同一次操作。"));
    } finally {
      consuming.current = false;
      if (mounted.current) {
        setBusyId("");
        // Preserve any redemption error while refreshing the persisted display.
        try { const current = await api.codexAccounts(executorId); if (mounted.current && selectedMachine.current === executorId) setState(current); } catch {}
      }
    }
  }

  async function setAutoReset(account: CodexAccount, enabled: boolean) {
    consuming.current = true;
    usageGeneration.current += 1;
    setBusyId(`auto:${account.id}`); setError(""); setNotice("");
    try {
      const saved = await api.setCodexAutoReset(executorId, account.id, enabled);
      if (mounted.current && selectedMachine.current === executorId) {
        setState(current => current && ({ ...current, accounts: current.accounts.map(item => item.id === account.id ? { ...item, autoResetEnabled: saved.enabled } : item) }));
        setNotice(saved.enabled ? "已开启自动使用重置卡。" : "已关闭自动用卡；额度用完后任务会停止。已提交的用卡请求无法撤回。");
      }
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : "设置保存失败，请重试。");
    } finally { consuming.current = false; if (mounted.current) setBusyId(""); }
  }

  async function remove(account: CodexAccount) {
    if (account.active || !window.confirm(`从 ${selectedExecutor?.machineName ?? "当前机器"} 删除“${account.label}”的登录凭据？\n\n此操作不会注销 ChatGPT 网站，也不会删除 OpenAI 账号。`)) return;
    setBusyId(account.id);
    setError("");
    setNotice("");
    try {
      setState(await api.deleteCodexAccount(executorId, account.id));
      setNotice(`${account.label} 已从 ${instance.productName} 移除。`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "账号删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function copyCode() {
    if (!login?.userCode) return;
    try {
      await navigator.clipboard.writeText(login.userCode);
      setCopied(true);
    } catch {
      setError("复制失败，请长按验证码手动复制。");
    }
  }

  const loginActive = Boolean(login && ["starting", "waiting_for_user"].includes(login.status)) || gemini.active || claude.active;
  const selectedExecutor = executors.find((executor) => executor.id === executorId) ?? null;
  const remote = selectedExecutor?.kind === "remote_worker";
  const workerVersion = selectedExecutor?.worker?.installedVersion?.split(".").map(Number) ?? [];
  const resetCapable = !remote || workerVersion[0] > 1 || (workerVersion[0] === 1 && (workerVersion[1] > 19 || (workerVersion[1] === 19 && workerVersion[2] >= 6)));

  async function chooseExecutor(nextId: string) {
    if (nextId === executorId) return;
    if (loginActive && login) {
      try { await api.cancelCodexAccountLogin(executorId, login.id); } catch {}
    }
    selectedMachine.current = nextId;
    setExecutorId(nextId); setState(null); setLogin(null); setAdding(false); setAccountType("codex"); setLabel(""); setError(""); setNotice("");
    void load(nextId).then((loaded) => { if (loaded) void refreshUsage(nextId); });
  }

  return <div className="codex-account-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) void close(); }}>
    <section className="codex-account-dialog ui-dialog" role="dialog" aria-modal="true" aria-labelledby="codex-account-title">
      <header>
        <div><ShieldCheck size={20} /><div><h2 id="codex-account-title" className="dialog-title">账号管理</h2><p className="dialog-description">选择机器，管理 Codex、Gemini 和 Claude Code 账号</p></div></div>
        <button ref={closeButton} type="button" aria-label="关闭账号管理" onClick={() => void close()}><X size={20} /></button>
      </header>

      <div className="codex-account-body">
        <label className="codex-account-executor">目标机器
          <select aria-label="目标机器" value={executorId} disabled={loginActive || Boolean(busyId) || Boolean(gemini.busy) || Boolean(claude.busy)} onChange={(event) => void chooseExecutor(event.target.value)}>
            {executors.map((executor) => <option key={executor.id} value={executor.id} disabled={executor.status !== "online" || !executor.codexAccountManagementCapable}>
              {executor.machineName} · {executor.status === "online" ? executor.codexAccountManagementCapable ? "可管理" : "需升级 Worker" : "离线"}
            </option>)}
          </select>
        </label>
        {selectedExecutor && <div className="codex-account-machine">
          <span>{remote ? <Monitor size={20} /> : <Server size={20} />}</span>
          <div><strong>{selectedExecutor.machineName}</strong><small>{remote ? `Windows Remote Worker · ${selectedExecutor.status === "online" ? "在线" : "离线"}` : `${instance.productName} 服务器 · 在线`}</small></div>
          <em>{selectedExecutor.codexAccountManagementCapable ? "账号保存在本机" : "需要升级 Worker"}</em>
        </div>}
        <div className="codex-account-summary">
          <ShieldCheck size={16} /><p>登录凭据仅保存在所选机器，不会返回浏览器或传到其他机器。</p>
        </div>
        <div className="codex-account-toolbar account-add-toolbar">
          <button type="button" className="codex-account-add" onClick={() => { setAdding(true); setLogin(null); gemini.resetLogin(); claude.resetLogin(); setError(""); setNotice(""); }} disabled={loginActive || Boolean(busyId) || Boolean(gemini.busy) || Boolean(claude.busy) || !selectedExecutor?.codexAccountManagementCapable}><Plus size={16} />新增账号</button>
        </div>

        {error && <div className="codex-account-alert error" role="alert">{error}</div>}
        {notice && <div className="codex-account-alert success" role="status"><Check size={15} />{notice}</div>}

        <div className="codex-account-section-title">
          <div><h3 className="dialog-section-heading">Codex <span className="codex-account-count" aria-label={`已保存 ${state?.accounts.length ?? "—"} 个账号`}>{state?.accounts.length ?? "—"}</span></h3><p className="dialog-description">当前账号用于这台机器之后启动的 Codex 任务</p></div>
          <div className="codex-account-toolbar">
            <button type="button" className="codex-account-refresh" disabled={refreshingUsage || Boolean(busyId) || !selectedExecutor?.codexAccountManagementCapable} onClick={() => void refreshUsage(executorId)}>
              {refreshingUsage ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}{refreshingUsage ? "正在刷新…" : "刷新重置卡"}
            </button>
          </div>
        </div>
        {!state && !error && <div className="codex-account-loading"><LoaderCircle className="spin" size={18} />正在读取账号…</div>}
        <div className="codex-account-list">
          {state?.accounts.length === 0 && <p className="codex-account-empty">这台机器还没有保存账号。点击“新增账号”完成登录。</p>}
          {state?.accounts.map((account) => <article key={account.id} className={`codex-account-card ${account.active ? "active" : ""}`}>
            <div className="codex-account-identity">
              <span className="codex-account-avatar"><UserRound size={20} /></span>
              <div className="codex-account-copy">
                <div className="codex-account-name"><h4>{account.label}</h4>{account.active && <span className="codex-account-active"><Check size={14} />当前机器使用中</span>}</div>
                <p>{account.email || "已验证的 ChatGPT 账号"} · {account.accountHint}</p>
              </div>
            </div>
            <p className="codex-account-last-used">{account.lastUsedAt ? `最近启用 ${formatDate(account.lastUsedAt)}` : `添加于 ${formatDate(account.createdAt)}`}</p>
            <dl className="codex-account-quota">
              <div><dt>剩余额度</dt><dd>{account.quotaRemainingPercent === null || account.quotaRemainingPercent === undefined ? "暂无数据" : `${Math.round(account.quotaRemainingPercent)}%`}</dd></div>
              <div><dt>额度重置</dt><dd>{account.quotaResetAt ? formatDate(account.quotaResetAt) : "暂无数据"}</dd></div>
            </dl>
            <div className="codex-account-reset-row">
              <CodexResetCreditDetails value={account.resetCredits} />
              <button type="button" className="codex-reset-use" disabled={Boolean(busyId) || !resetCapable || loginActive}
                title={resetCapable ? "使用前重新核对，优先使用最早到期的一张" : "请先升级 Worker"}
                onClick={() => void consumeReset(account)}>
                {busyId === `reset:${account.id}` && <LoaderCircle className="spin" size={16} />}
                {busyId === `reset:${account.id}` ? "正在使用…" : "使用重置卡"}
              </button>
            </div>
            <div className="codex-auto-reset-setting">
              <label><input type="checkbox" checked={account.autoResetEnabled !== false} disabled={Boolean(busyId)}
                aria-label={`${account.label} 自动使用重置卡`} onChange={event => void setAutoReset(account, event.target.checked)} />
                <span>自动使用重置卡{busyId === `auto:${account.id}` ? " · 保存中…" : ""}</span></label>
              <p className="dialog-description">剩余额度 ≤1%（含用尽）或重置卡将在 1 小时内到期时，优先使用最早到期的一张。同一账号在各台机器共用此开关；取消勾选后不再自动用卡，额度用完即停止。</p>
            </div>
            <div className="codex-account-actions">
              {account.active
                ? <span className="codex-account-current">新的 Codex 任务使用此账号</span>
                : <button type="button" className="primary" disabled={Boolean(busyId)} onClick={() => void activate(account)}>{busyId === account.id ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}切换</button>}
              <button type="button" className="danger" aria-label={`删除 ${account.label}`} title={account.active ? "请先切换到其他账号" : "删除账号"} disabled={account.active || Boolean(busyId)} onClick={() => void remove(account)}><Trash2 size={16} /></button>
            </div>
          </article>)}
        </div>

        <CodexAutoResetHistory key={executorId} executorId={executorId} />

        <GeminiAccountList management={gemini} disabled={Boolean(busyId) || Boolean(login && ["starting", "waiting_for_user"].includes(login.status))} />

        <ClaudeAccountList management={claude} disabled={Boolean(busyId) || gemini.active || Boolean(login && ["starting", "waiting_for_user"].includes(login.status))} />

        {adding && <section className="codex-login-panel" aria-label="新增账号">
          <div className="codex-login-heading"><div><h3 className="dialog-section-heading">新增账号</h3><p className="dialog-description">{accountType === "codex" ? "使用设备码在你自己的浏览器中完成 ChatGPT 登录" : accountType === "claude" ? "在 Claude 官方页面授权，凭据仅保存在所选机器" : "在 Google 官方页面登录用于 Gemini 的账号"}</p></div>{!loginActive && <button type="button" aria-label="收起新增账号" disabled={Boolean(busyId) || Boolean(gemini.busy) || Boolean(claude.busy)} onClick={() => setAdding(false)}><X size={18} /></button>}</div>
          <label>账号类型<select ref={accountTypeSelect} aria-label="账号类型" value={accountType} disabled={loginActive || Boolean(busyId) || Boolean(gemini.busy) || Boolean(claude.busy)} onChange={(event) => { setAccountType(event.target.value as "codex" | "gemini" | "claude"); setLogin(null); gemini.resetLogin(); claude.resetLogin(); }}><option value="codex">Codex · ChatGPT 账号</option><option value="gemini">Gemini · Google 账号</option><option value="claude">Claude Code · Claude 官方账号</option></select></label>
          {!login && !gemini.login && !claude.login && <>
            <label>账号备注（可选）<input value={label} maxLength={60} placeholder="例如：个人 Plus、公司账号" onChange={(event) => setLabel(event.target.value)} /></label>
            {accountType === "gemini" && gemini.state && !gemini.state.runtimeAvailable && <p className="dialog-description">{gemini.state.loginAvailable ? "首次登录会在当前机器自动准备 Gemini 服务，可能需要稍等片刻。" : gemini.state.error || "这台机器暂未准备好 Gemini 登录服务。"}</p>}
            <button type="button" className="codex-login-start" disabled={Boolean(busyId) || Boolean(gemini.busy) || Boolean(claude.busy) || (accountType === "gemini" && !gemini.state?.runtimeAvailable && !gemini.state?.loginAvailable) || (accountType === "claude" && !claude.state?.loginAvailable)} onClick={() => accountType === "codex" ? void beginLogin() : accountType === "claude" ? void claude.begin(label) : void gemini.begin(label)}>{busyId === "login" || gemini.busy === "login" ? <LoaderCircle className="spin" size={16} /> : <ExternalLink size={16} />}{accountType === "codex" ? "生成登录验证链接" : accountType === "claude" ? "生成 Claude 官方登录链接" : gemini.busy === "login" ? "正在准备 Google 登录…" : "生成 Google 登录链接"}</button>
          </>}
          {accountType === "gemini" && <GeminiLoginFlow management={gemini} />}
          {accountType === "claude" && <ClaudeLoginFlow management={claude} />}
          {accountType === "codex" && login && <div className="codex-login-flow">
            <ol>
              <li className={login.verificationUrl ? "done" : "current"}><span>1</span><div><strong>生成验证信息</strong><small>{login.verificationUrl ? "已准备" : "正在连接登录服务…"}</small></div></li>
              <li className={login.status === "succeeded" ? "done" : login.verificationUrl ? "current" : ""}><span>2</span><div><strong>在浏览器完成验证</strong><small>打开链接，登录目标 ChatGPT 账号并输入一次性代码</small></div></li>
              <li className={login.status === "succeeded" ? "done" : ""}><span>3</span><div><strong>目标机器自动确认并保存</strong><small>本页会自动更新，无需粘贴任何 token</small></div></li>
            </ol>
            {login.verificationUrl && login.userCode && login.status !== "succeeded" && <div className="codex-device-code">
              <div><small>一次性验证码</small><strong>{login.userCode}</strong></div>
              <button type="button" onClick={() => void copyCode()}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "已复制" : "复制"}</button>
              <a href={login.verificationUrl} target="_blank" rel="noopener noreferrer">打开验证页面<ExternalLink size={14} /></a>
            </div>}
            {login.status === "succeeded" && <div className="codex-login-complete"><Check size={18} /><div><strong>账号验证完成</strong><small>{login.account?.label} 已安全保存，可在上方切换。</small></div></div>}
            {(login.status === "failed" || login.status === "cancelled") && <div className="codex-account-alert error">{login.error || "登录验证未完成"}</div>}
            <div className="codex-login-footer">
              {loginActive && <><span><LoaderCircle className="spin" size={14} />等待账号验证，链接约 15 分钟有效</span><button type="button" disabled={busyId === "cancel-login"} onClick={() => void cancelLogin()}>取消</button></>}
              {(login.status === "failed" || login.status === "cancelled") && <button type="button" onClick={() => setLogin(null)}>重新发起</button>}
            </div>
          </div>}
        </section>}

        <p className="codex-account-footnote">账号切换按机器隔离：服务器、COM、home 各自保管自己的登录。切换仅影响所选机器之后启动的任务；有任务运行时会安全拒绝。</p>
      </div>
    </section>
  </div>;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}
