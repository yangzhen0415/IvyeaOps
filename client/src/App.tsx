import { lazyRetry } from "./lib/lazyRetry";
import CreativeShell from "./pages/workbench/CreativeShell";
import { createContext, Suspense, useContext, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useSearchParams } from "react-router-dom";
import MainLayout from "./layouts/MainLayout";
import ErrorBoundary from "./components/ErrorBoundary";
import { ConfirmProvider } from "./components/ConfirmDialog";
import AutoFixProvider from "./components/AutoFixProvider";
import Login from "./pages/Login";
import NotFound from "./pages/NotFound";
import { EmptyState } from "./components/ds";
import Home from "./pages/workbench/Home";
const AuditLog = lazyRetry(() => import("./pages/workbench/AuditLog"));
const PersonalOps = lazyRetry(() => import("./pages/workbench/PersonalOps"));
import Overview from "./pages/workbench/Home";
import Setup from "./pages/Setup";
// Workbench boards are lazy-loaded (each becomes its own chunk fetched on first
// navigation), so the initial bundle no longer ships every board up front. The
// Suspense boundary lives in MainLayout (around <Outlet/> and the persistent /
// keep-alive boards). Home / Login / NotFound / Setup stay eager (shell).
const ProductSelection = lazyRetry(() => import("./pages/workbench/ProductSelection"));
const CargoSimulator = lazyRetry(() => import("./pages/workbench/CargoSimulator"));
const ProductContent = lazyRetry(() => import("./pages/workbench/ProductContent"));
const StudioTools = lazyRetry(() => import("./pages/workbench/StudioTools"));
const AmazonImageStudio = lazyRetry(() => import("./pages/workbench/AmazonImageStudio"));
const CharacterStudio = lazyRetry(() => import("./pages/workbench/CharacterStudio"));
const VideoTemplates = lazyRetry(() => import("./pages/workbench/VideoTemplates"));
const VideoStudio = lazyRetry(() => import("./pages/workbench/VideoStudio"));
const VideoTools = lazyRetry(() => import("./pages/workbench/VideoTools"));
const MarketingStudio = lazyRetry(() => import("./pages/workbench/MarketingStudio"));
const DeveloperApi = lazyRetry(() => import("./pages/workbench/DeveloperApi"));
const KeywordStrategy = lazyRetry(() => import("./pages/workbench/KeywordStrategy"));
const Tools = lazyRetry(() => import("./pages/workbench/Tools"));
const ListingWorkbench = lazyRetry(() => import("./pages/workbench/listing/ListingWorkbench"));
const Market = lazyRetry(() => import("./pages/workbench/Market"));
const Playbook = lazyRetry(() => import("./pages/workbench/Playbook"));
const HubSettings = lazyRetry(() => import("./pages/workbench/HubSettings"));

const MarketDashboard = lazyRetry(() => import("./pages/workbench/Home"));
const StoreDashboard = lazyRetry(() => import("./pages/workbench/Home").then(m => ({default:m.Store})));
const Console = lazyRetry(() => import("./pages/workbench/Console"));
const Automation = lazyRetry(() => import("./pages/workbench/Automation"));
const Inbox = lazyRetry(() => import("./pages/workbench/Inbox"));
const BiPage = lazyRetry(() => import("./pages/workbench/bi/BiPage"));
const AsinDetail = lazyRetry(() => import("./pages/workbench/AsinDetail"));
const Capabilities = lazyRetry(() => import("./pages/workbench/Capabilities"));
const Approvals = lazyRetry(() => import("./pages/workbench/Approvals"));

const UserManual = lazyRetry(() => import("./pages/workbench/UserManual"));
const PersonalConnections = lazyRetry(() => import("./pages/workbench/PersonalConnections"));
const FreightQuote = lazyRetry(() => import("./pages/workbench/FreightQuote"));
const OffsiteFinder = lazyRetry(() => import("./pages/workbench/OffsiteFinder"));
const ProductDossier = lazyRetry(() => import("./pages/workbench/ProductDossier"));
const Users = lazyRetry(() => import("./pages/workbench/Users"));
const ImageGen = lazyRetry(() => import("./pages/workbench/ImageGen"));
const ImageTranslate = lazyRetry(() => import("./pages/workbench/ImageTranslate"));
const PatentLookup = lazyRetry(() => import("./pages/workbench/PatentLookup"));
const IdeaSkill = lazyRetry(() => import("./pages/workbench/IdeaSkill"));
const SkillTools = lazyRetry(() => import("./pages/workbench/SkillTools"));
const SkillHub = lazyRetry(() => import("./pages/workbench/SkillHub"));
const DeepAnalysis = lazyRetry(() => import("./pages/workbench/DeepAnalysis"));
const LingXing = lazyRetry(() => import("./pages/workbench/LingXingRedirect"));
import { me } from "./api/client";
import { getSetupStatus, type SetupChecks } from "./api/setup";

// ---------------------------------------------------------------------------
// Auth context — exposes the current user's role to all pages / the layout.
// ---------------------------------------------------------------------------

export type Role = "admin" | "user";
const AuthCtx = createContext<{ role: Role; username: string; permissions: string[] }>({ role: "user", username: "", permissions: [] });
export const useAuth = () => useContext(AuthCtx);

// ---------------------------------------------------------------------------
// Auth guard — also checks whether the first-run wizard is needed (admin only).
// ---------------------------------------------------------------------------

type AuthState = "loading" | "setup" | "ok" | "no";

function RequireAuth({ children }: { children: JSX.Element }) {
  const [state, setState] = useState<AuthState>("loading");
  const [setupChecks, setSetupChecks] = useState<SetupChecks | null>(null);
  const [auth, setAuth] = useState<{ role: Role; username: string; permissions: string[] }>({ role: "user", username: "", permissions: [] });

  useEffect(() => {
    me()
      .then(async (u) => {
        setAuth({ role: u.role, username: u.username, permissions: u.permissions || [] });
        // First-run wizard is admin-only; registered users skip it.
        if (u.role !== "admin") {
          setState("ok");
          return;
        }
        try {
          const s = await getSetupStatus();
          if (s.needs_setup) {
            setSetupChecks(s.checks);
            setState("setup");
          } else {
            setState("ok");
          }
        } catch {
          setState("ok");
        }
      })
      .catch(() => setState("no"));
  }, []);

  useEffect(() => {
    if (state !== "ok") return;
    let live = true;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const u = await me();
        if (!live) return;
        if (u.username !== auth.username || u.role !== auth.role) {
          window.location.reload();
          return;
        }
        const permissions = u.permissions || [];
        setAuth(old => old.permissions.join() === permissions.join() ? old : { ...old, permissions });
      } catch (err: any) {
        if (live && [401,403].includes(err.response?.status)) setState("no");
      }
    };
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [state, auth.username, auth.role]);

  if (state === "loading") {
    return (
      <div
        style={{
          display: "grid",
          placeItems: "center",
          height: "100vh",
          background: "var(--bg)",
          color: "var(--t3)",
          fontSize: 11,
          letterSpacing: ".1em",
        }}
      >
        <span>
          <span className="spin" style={{ marginRight: 8 }} />
          AUTHENTICATING...
        </span>
      </div>
    );
  }
  if (state === "no") return <Navigate to="/login" replace />;
  if (state === "setup" && setupChecks) return <Setup checks={setupChecks} />;
  return (
    <AuthCtx.Provider value={auth}>
      <AutoFixProvider>{children}</AutoFixProvider>
    </AuthCtx.Provider>
  );
}

function AdminPage({ children }: { children: React.ReactNode }) {
  return useAuth().role === "admin" ? children : <NotFound />;
}

function ModulePage({ name, children, personal = false }: { name: string; children: JSX.Element; personal?: boolean }) {
  const { role, permissions } = useAuth();
  if (role === "admin") return children;
  if (!permissions.includes(name) && (name === "skill-hub" || name === "tools")) {
    const label = name === "skill-hub" ? "Skill 中心" : "分析工具";
    return <EmptyState icon="skill" title={`当前账号尚未开通「${label}」`}
      desc={`请联系管理员，在「用户管理」中为该账号勾选「${label}」并保存。`} />;
  }
  if (!permissions.includes(name)) return <NotFound />;
  return personal ? <PersonalOps key={name} module={name}/> : children;
}

function StartPage() {
  const { role, permissions } = useAuth();
  return role === "admin" || permissions.includes("dashboard") ? <Home/> : <PersonalOps module="home"/>;
}

// Old bookmarks and search results link to the admin capability dashboard.
// Only its skills tab has a user-facing equivalent.
function CapabilityEntry() {
  const { role } = useAuth();
  const [params] = useSearchParams();
  if (role === "admin" && (params.get("tab") !== "skills" || params.has("advanced")
      || params.has("seg") || params.has("sub") || params.has("tool"))) return <Capabilities />;
  if (params.get("tab") !== "skills") return <NotFound />;
  return <ModulePage name="skill-hub"><Navigate to={`/skill-hub?${params}`} replace /></ModulePage>;
}

export default function App() {
  return (
    <BrowserRouter>
      <ConfirmProvider>
      <ErrorBoundary>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/product-content" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载商品内容工作室…</div>}><ProductContent /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/ai-tools" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载创作工具…</div>}><StudioTools /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/creative-tools/:toolSlug" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载创作工具…</div>}><StudioTools /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/ai-photo-retouching" element={<Navigate to="/creative-tools/ai-photo-retouching" replace />} />
          <Route path="/ai-photo-editor" element={<Navigate to="/creative-tools/ai-photo-editor" replace />} />
          <Route path="/ai-text-remover" element={<Navigate to="/creative-tools/ai-text-remover" replace />} />
          <Route path="/ai-relight" element={<Navigate to="/creative-tools/ai-relight" replace />} />
          <Route path="/ai-image-resizer" element={<Navigate to="/creative-tools/ai-image-resizer" replace />} />
          <Route path="/cleanup-pictures" element={<Navigate to="/creative-tools/cleanup-pictures" replace />} />
          <Route path="/ai-background-changer" element={<Navigate to="/creative-tools/ai-background-changer" replace />} />
          <Route path="/ai-image-upscaler" element={<Navigate to="/creative-tools/ai-image-upscaler" replace />} />
          <Route path="/ai-image-translator" element={<Navigate to="/creative-tools/ai-image-translator" replace />} />
          <Route path="/ugc-prompt-generator" element={<Navigate to="/creative-tools/ugc-prompt-generator" replace />} />
          <Route path="/ai-unboxing-video-generator" element={<Navigate to="/creative-tools/ai-unboxing-video-generator" replace />} />
          <Route path="/before-after-video-generator" element={<Navigate to="/creative-tools/before-after-video-generator" replace />} />
          <Route path="/try-on-video-generator" element={<Navigate to="/creative-tools/try-on-video-generator" replace />} />
          <Route path="/ai-video-enhancer" element={<Navigate to="/creative-tools/ai-video-enhancer" replace />} />
          <Route path="/ai-clothes-changer" element={<Navigate to="/creative-tools/ai-clothes-changer" replace />} />
          <Route path="/ai-amazon-a-plus-content-generator" element={<Navigate to="/creative-tools/ai-amazon-a-plus-content-generator" replace />} />
          <Route path="/ai-product-listing-image-set-generator" element={<Navigate to="/creative-tools/ai-product-listing-image-set-generator" replace />} />
          <Route path="/ai-ghost-mannequin-generator" element={<Navigate to="/creative-tools/ai-ghost-mannequin-generator" replace />} />
          <Route path="/ai-flat-lay-generator" element={<Navigate to="/creative-tools/ai-flat-lay-generator" replace />} />
          <Route path="/ai-food-photography" element={<Navigate to="/creative-tools/ai-food-photography" replace />} />
          <Route path="/ai-poster-generator" element={<Navigate to="/creative-tools/ai-poster-generator" replace />} />
          <Route path="/ai-hairstyle-changer" element={<Navigate to="/creative-tools/ai-hairstyle-changer" replace />} />
          <Route path="/virtual-try-on" element={<Navigate to="/creative-tools/virtual-try-on" replace />} />
          <Route path="/ai-pose-generator" element={<Navigate to="/creative-tools/ai-pose-generator" replace />} />
          <Route path="/green-screen-remover" element={<Navigate to="/creative-tools/green-screen-remover" replace />} />
          <Route path="/product-in-hand" element={<Navigate to="/creative-tools/product-in-hand" replace />} />
          <Route path="/account-generation" element={<Navigate to="/creative-tools/account-generation" replace />} />
          <Route path="/amazon-image-studio" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载亚马逊图片工作台…</div>}><AmazonImageStudio /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/digital-human" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载数字人口播…</div>}><CharacterStudio key="avatar" mode="avatar" /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/motion-transfer" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载动作迁移…</div>}><CharacterStudio key="motion" mode="motion" /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/video-templates" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载视频制作模板…</div>}><VideoTemplates /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/video-studio" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载视频工作室…</div>}><VideoStudio /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/video-tools" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载视频工具…</div>}><VideoTools /></Suspense></CreativeShell></RequireAuth>} />
          <Route path="/marketing-studio" element={<RequireAuth><CreativeShell><Suspense fallback={<div role="status">正在加载营销工作室…</div>}><MarketingStudio /></Suspense></CreativeShell></RequireAuth>} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <MainLayout />
              </RequireAuth>
            }
          >
            <Route index element={<StartPage />} />
            <Route path="cargo-loading" element={<CargoSimulator />} />
            <Route path="overview" element={<ModulePage name="dashboard"><Overview /></ModulePage>} />
            <Route path="product-selection" element={<Navigate to="/" replace />} />
            <Route path="developer" element={<DeveloperApi />} />
            <Route path="tools" element={<Navigate to="/" replace />} />
            <Route path="skill" element={<Navigate to="/skill-hub" replace />} />
            <Route path="skill/browse" element={<Navigate to="/skill-hub?seg=manage" replace />} />
            <Route path="skill/trash" element={<Navigate to="/skill-hub?seg=manage&sub=trash" replace />} />
            <Route path="skill/settings" element={<AdminPage><Navigate to="/capabilities?tab=skills&seg=manage&sub=settings" replace /></AdminPage>} />
            <Route path="listing" element={<Navigate to="/" replace />} />
            <Route path="freight" element={<FreightQuote />} />
            <Route path="offsite-finder" element={<OffsiteFinder />} />
            <Route path="product-dossier" element={<ProductDossier />} />
            <Route path="market" element={<Market />} />
            <Route path="keywords" element={<KeywordStrategy />} />
            <Route path="playbook" element={<Navigate to="/" replace />} />
            <Route path="users" element={<AdminPage><Users /></AdminPage>} />
            <Route path="audit" element={<AdminPage><AuditLog /></AdminPage>} />
            <Route path="assistant" element={<Navigate to="/" replace />} />
            <Route path="imagegen" element={<Navigate to="/" replace />} />
            <Route path="image-translate" element={<Navigate to="/" replace />} />
            <Route path="patent-lookup" element={<Navigate to="/" replace />} />
            <Route path="idea-skill" element={<AdminPage><IdeaSkill /></AdminPage>} />
            <Route path="skill-tools" element={<ModulePage name="tools"><SkillTools /></ModulePage>} />
            <Route path="skill-hub" element={<ModulePage name="skill-hub"><SkillHub /></ModulePage>} />
            <Route path="deep-analysis" element={<DeepAnalysis />} />
            <Route path="lingxing" element={<Navigate to="/" replace />} />
            <Route path="hub-settings" element={<AdminPage><HubSettings /></AdminPage>} />

            <Route path="dashboard" element={<ModulePage name="dashboard"><MarketDashboard /></ModulePage>} />
            <Route path="store" element={<ModulePage name="store" personal><StoreDashboard /></ModulePage>} />
            <Route path="console" element={<ModulePage name="console" personal><Console /></ModulePage>} />
            <Route path="automation" element={<ModulePage name="automation" personal><Automation /></ModulePage>} />
            <Route path="schedules" element={<Navigate to="/automation" replace />} />
            <Route path="inbox" element={<ModulePage name="inbox"><Inbox /></ModulePage>} />
            <Route path="bi" element={<ModulePage name="bi"><BiPage /></ModulePage>} />
            <Route path="asin/:asin" element={<AdminPage><AsinDetail /></AdminPage>} />
            <Route path="capabilities" element={<CapabilityEntry />} />
            <Route path="approvals" element={<AdminPage><Approvals /></AdminPage>} />
            <Route path="manual" element={<UserManual />} />
            <Route path="connections" element={<PersonalConnections />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </ErrorBoundary>
      </ConfirmProvider>
    </BrowserRouter>
  );
}






