import { localPreferences } from '../storage/local-preferences.js';

/**
 * The signed-in user's workspace: which businesses they belong to, their
 * role/permissions in each, the business they are currently working in, and
 * the branches they may use.
 *
 * IMPORTANT: this data is fetched from the server and exists to shape the UI
 * (hide buttons, pick screens). It is NOT a security boundary - a user can
 * edit anything in browser memory. The backend authorises every request.
 *
 * @typedef {import('../api/resources.js').Membership} Membership
 * @typedef {import('../api/resources.js').Branch} Branch
 * @typedef {{
 *   status: 'idle' | 'loading' | 'ready' | 'error',
 *   profile: { id: string, email: string | null, fullName: string } | null,
 *   memberships: Membership[],
 *   activeBusinessId: string | null,
 *   branches: Branch[],
 *   activeBranchId: string | null,
 *   error: string | null,
 * }} WorkspaceState
 */

const ACTIVE_BUSINESS_KEY = 'active-business';
const activeBranchKey = (/** @type {string} */ businessId) => `active-branch:${businessId}`;

/**
 * @param {{
 *   api: {
 *     getMe: () => Promise<import('../api/resources.js').Me>,
 *     listBranches: () => Promise<Branch[]>,
 *   },
 *   storage?: { get(key: string): unknown, set(key: string, value: unknown): void },
 * }} deps
 */
export function createWorkspaceStore({ api, storage = localPreferences }) {
  /** @type {WorkspaceState} */
  let state = emptyState();
  /** @type {Set<(state: WorkspaceState) => void>} */
  const listeners = new Set();
  /** @type {Promise<void> | null} */
  let loading = null;
  // Bumped on clear() so a response that arrives after sign-out is ignored.
  let generation = 0;

  /** @returns {WorkspaceState} */
  function emptyState() {
    return {
      status: 'idle',
      profile: null,
      memberships: [],
      activeBusinessId: null,
      branches: [],
      activeBranchId: null,
      error: null,
    };
  }

  /** @param {Partial<WorkspaceState>} patch */
  const setState = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener(state));
  };

  /** @param {Membership[]} memberships */
  const chooseBusiness = (memberships) => {
    const stored = storage.get(ACTIVE_BUSINESS_KEY);
    const found = memberships.find((m) => m.businessId === stored);
    return found?.businessId ?? memberships[0]?.businessId ?? null;
  };

  /** Loads the branches of the active business and picks the active branch. */
  async function loadBranches(/** @type {number} */ forGeneration) {
    if (!state.activeBusinessId) {
      setState({ branches: [], activeBranchId: null });
      return;
    }
    const businessId = state.activeBusinessId;
    let branches = [];
    try {
      branches = (await api.listBranches()).filter((b) => b.isActive);
    } catch {
      // Branches are secondary; the rest of the app can still work.
    }
    if (forGeneration !== generation || businessId !== state.activeBusinessId) return;

    // Keep what the user is working in if it still exists (a refresh after
    // adding a branch must not silently move them), else their remembered
    // choice, else the first branch.
    const stored = storage.get(activeBranchKey(businessId));
    const activeBranchId =
      branches.find((b) => b.id === state.activeBranchId)?.id ??
      branches.find((b) => b.id === stored)?.id ??
      branches[0]?.id ??
      null;
    setState({ branches, activeBranchId });
  }

  async function doLoad() {
    const forGeneration = generation;
    setState({ status: 'loading', error: null });
    try {
      const me = await api.getMe();
      if (forGeneration !== generation) return;
      const activeBusinessId = chooseBusiness(me.memberships);
      setState({
        status: 'ready',
        profile: me.user,
        memberships: me.memberships,
        activeBusinessId,
        error: null,
      });
      if (activeBusinessId) storage.set(ACTIVE_BUSINESS_KEY, activeBusinessId);
      await loadBranches(forGeneration);
    } catch (error) {
      if (forGeneration !== generation) return;
      setState({
        status: 'error',
        error: error instanceof Error ? error.message : 'Could not load your workspace.',
      });
    }
  }

  const store = {
    getState: () => state,

    /**
     * @param {(state: WorkspaceState) => void} listener
     * @returns {() => void}
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** (Re)loads the workspace from the server. Concurrent calls share one request. */
    load() {
      if (!loading) {
        loading = doLoad().finally(() => {
          loading = null;
        });
      }
      return loading;
    },

    /** Loads once; later calls resolve immediately until `clear()` or an error. */
    async ensureLoaded() {
      if (state.status === 'ready') return;
      await store.load();
    },

    /** Forget everything (sign-out, user change). */
    clear() {
      generation += 1;
      loading = null;
      state = emptyState();
      listeners.forEach((listener) => listener(state));
    },

    /** @param {string} businessId */
    async setActiveBusiness(businessId) {
      if (!state.memberships.some((m) => m.businessId === businessId)) return;
      storage.set(ACTIVE_BUSINESS_KEY, businessId);
      setState({ activeBusinessId: businessId, branches: [], activeBranchId: null });
      await loadBranches(generation);
    },

    /** @param {string} branchId */
    setActiveBranch(branchId) {
      const { activeBusinessId, branches } = state;
      if (!activeBusinessId || !branches.some((b) => b.id === branchId)) return;
      storage.set(activeBranchKey(activeBusinessId), branchId);
      setState({ activeBranchId: branchId });
    },

    /** Re-fetches the active business's branches (after adding or editing one). */
    refreshBranches: () => loadBranches(generation),

    getActiveMembership() {
      return state.memberships.find((m) => m.businessId === state.activeBusinessId) ?? null;
    },

    /**
     * UI hint only. Hides things the user cannot do; the server enforces it.
     * @param {string} permission
     */
    can(permission) {
      return store.getActiveMembership()?.permissions.includes(permission) ?? false;
    },
  };

  return store;
}

/** @typedef {ReturnType<typeof createWorkspaceStore>} WorkspaceStore */
