import {
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  redirect,
  rootRouteId,
} from "@tanstack/react-router";
import { Suspense } from "react";
import AppShell from "@/app/app-shell";
import ModuleLoadingFallback from "@/app/module-loading-fallback";
import NotFoundPage from "@/app/not-found-page";
import ProjectModuleRoute from "@/app/project-module-route";
import RouteErrorPage from "@/app/route-error-page";
import { isProjectModule, legacyModuleTarget } from "@/app/project-modules";
import { validateProjectModuleSearch } from "@/app/project-search";
import { lazyWithRetry } from "@/lib/lazy-with-retry";

const OverviewPage = lazyWithRetry(
  () => import("@/features/workspace-overview/pages/overview-page"),
);
const ProjectsPage = lazyWithRetry(() => import("@/features/projects"));
const ConnectionsPage = lazyWithRetry(() => import("@/features/connections"));
const SystemPage = lazyWithRetry(() => import("@/features/system-ops"));

const rootRoute = createRootRoute({
  component: () => <Outlet />,
  notFoundComponent: () => (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-12">
      <NotFoundPage />
    </main>
  ),
  errorComponent: ({ error, reset }) => (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-12">
      <RouteErrorPage error={error} reset={reset} />
    </main>
  ),
});

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_shell",
  component: AppShell,
});

const indexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  component: () => (
    <Suspense fallback={<ModuleLoadingFallback />}>
      <OverviewPage />
    </Suspense>
  ),
});

// Workspace-level tools: not scoped to one project, so they never sit under /projects/$projectId.
const projectsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/projects",
  component: () => (
    <Suspense fallback={<ModuleLoadingFallback />}>
      <ProjectsPage />
    </Suspense>
  ),
});

const connectionsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/connections",
  component: () => (
    <Suspense fallback={<ModuleLoadingFallback />}>
      <ConnectionsPage />
    </Suspense>
  ),
});

const systemRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/system",
  component: () => (
    <Suspense fallback={<ModuleLoadingFallback />}>
      <SystemPage />
    </Suspense>
  ),
});

// Opening a project without a module lands on the Shot Board, the centre of production work.
const projectIndexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/projects/$projectId",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/projects/$projectId/$module",
      params: { projectId: params.projectId, module: "shot-board" },
      replace: true,
    });
  },
});

const projectModuleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/projects/$projectId/$module",
  // Optional module navigation state: the Shot Board reads `?shot=&tab=`, Script & Story Bible
  // reads `?view=`. Links to another module do not carry it over.
  validateSearch: validateProjectModuleSearch,
  beforeLoad: ({ params }) => {
    const legacy = legacyModuleTarget(params.module);
    if (legacy?.kind === "workspace") throw redirect({ to: legacy.to, replace: true });
    if (legacy?.kind === "project") {
      throw redirect({
        to: "/projects/$projectId/$module",
        params: { projectId: params.projectId, module: legacy.module },
        replace: true,
      });
    }
    // Unknown modules get the same 404 page as any other unknown URL.
    if (!isProjectModule(params.module)) {
      throw notFound({ routeId: rootRouteId });
    }
  },
  component: ProjectModuleRoute,
});

const shellChildren = shellRoute.addChildren([
  indexRoute,
  projectsRoute,
  connectionsRoute,
  systemRoute,
  projectIndexRoute,
  projectModuleRoute,
]);
export const routeTree = rootRoute.addChildren([shellChildren]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultErrorComponent: ({ error, reset }) => (
    <RouteErrorPage error={error} reset={reset} headingLevel={2} />
  ),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
