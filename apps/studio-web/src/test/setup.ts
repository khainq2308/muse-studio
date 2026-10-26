import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import "@/lib/i18n";

// App-level integration tests mount the router, and every route loads its own lazy chunk.
// With the test files running in parallel the first render of a route regularly exceeded the
// default 1 s of findBy*/waitFor (flaky on main too); the assertions are unchanged.
configure({ asyncUtilTimeout: 4000 });
