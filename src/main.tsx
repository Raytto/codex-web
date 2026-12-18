import { instance } from "./instance";
document.documentElement.dataset.brandTheme = instance.theme;
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { installMobileViewportRecovery } from "./mobile-viewport";
import { applyThemePreference, readStoredThemePreference } from "./theme";
import "./styles.css";

document.documentElement.dataset.brandTheme = instance.theme;
applyThemePreference(readStoredThemePreference());
installMobileViewportRecovery();

class WorkspaceBoundary extends Component<{children:ReactNode}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){
    if (!this.state.failed) return this.props.children;
    return <main className="boot startup-status" role="alert">
      <p>页面显示遇到问题。你可以重新打开工作区，服务器上的任务会继续运行。</p>
      <button type="button" className="primary-button" onClick={()=>this.setState({failed:false})}>重新打开工作区</button>
    </main>;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <WorkspaceBoundary><App /></WorkspaceBoundary>
  </StrictMode>,
);
