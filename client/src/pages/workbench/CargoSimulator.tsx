import { useSearchParams } from "react-router-dom";
/// <reference types="vite/client" />
import cartonHtml from "../../../public/carton-calculator/index.html?raw";
import threeUrl from "../../assets/logistics/three.r128.min.js?url";
import controlsUrl from "../../assets/logistics/OrbitControls.r128.js?url";
import "./CargoSimulator.css";
const documentHtml = cartonHtml
  .replace('/cargo-simulator/vendor/three.min.js', threeUrl)
  .replace('/cargo-simulator/vendor/OrbitControls.js', controlsUrl);
export default function CargoSimulator() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "container" ? "container" : "carton";
  return (
    <section className="logistics-workspace">
      <header><div><h1>物流装箱与装柜</h1><p>从产品装箱，到集装箱配载与托盘规划。</p></div><nav aria-label="物流计算模式">{[["carton", "产品装外箱"], ["container", "装柜与托盘"]].map(([key, label]) => <button key={key} aria-pressed={view === key} onClick={() => setParams({view:key})}>{label}</button>)}</nav></header>
    <iframe
      key={view}
      title={view === "carton" ? "产品装箱计算器" : "集装箱与托盘模拟器"}
      src={view === "container" ? "/cargo-simulator/index.html" : undefined}
      srcDoc={view === "carton" ? documentHtml : undefined}
      sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"
      style={{ display: "block", width: "100%", flex:1, minHeight:600, border: 0, background: view === "carton" ? "#0f172a" : "#fff" }}
    />
    </section>
  );
}
