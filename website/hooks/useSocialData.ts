"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { computeSidebarStats, useDashboardShell } from "@/components/dashboard/DashboardShell";
import { ExpenseService } from "@/lib/services/ExpenseService";
import { FriendService } from "@/lib/services/FriendService";
import { GroupService } from "@/lib/services/GroupService";
import type { ExpenseItem } from "@/lib/models/ExpenseItem";
import type { FriendModel } from "@/lib/models/FriendModel";
import type { GroupModel } from "@/lib/models/GroupModel";

export interface SocialData {
    /** The signed-in user's ledger id (phone, as the app keys users). */
    me: string;
    status: "loading" | "ready" | "error";
    error: string | null;
    friends: FriendModel[];
    groups: GroupModel[];
    /** users/{me}/groups docs, used only to name deleted groups. */
    groupMirror: GroupModel[];
    expenses: ExpenseItem[];
    /** Parts that failed to load (the rest still shows). */
    partial: string[];
    reload: () => void;
}

/**
 * Loads what the Friends and Groups pages need, once: friends, groups and the
 * user's whole expense ledger (filtered client-side; the friendIds
 * array-contains + date query needs an index that does not exist).
 */
export function useSocialData(): SocialData {
    const { user, loading } = useAuth();
    const router = useRouter();
    const { setSidebarStats } = useDashboardShell();
    const me = user?.phoneNumber || user?.uid || "";

    const [state, setState] = useState<Omit<SocialData, "me" | "reload">>({
        status: "loading",
        error: null,
        friends: [],
        groups: [],
        groupMirror: [],
        expenses: [],
        partial: [],
    });
    const [nonce, setNonce] = useState(0);
    const reload = useCallback(() => setNonce((n) => n + 1), []);

    useEffect(() => {
        if (!loading && !user) router.push("/login");
    }, [loading, user, router]);

    useEffect(() => {
        if (!me) return;
        let cancelled = false;
        setState((s) => ({ ...s, status: "loading", error: null }));

        Promise.allSettled([
            ExpenseService.getExpenses(me),
            FriendService.getFriends(me),
            GroupService.getGroupsForUser(me),
        ]).then(([expRes, friendRes, groupRes]) => {
            if (cancelled) return;
            const partial: string[] = [];
            if (friendRes.status === "rejected") {
                console.error("[Friends] Failed to load friends:", friendRes.reason);
                partial.push("friends");
            }
            if (groupRes.status === "rejected") {
                console.error("[Friends] Failed to load groups:", groupRes.reason);
                partial.push("groups");
            }
            if (expRes.status === "rejected") {
                console.error("[Friends] Failed to load expenses:", expRes.reason);
                setState((s) => ({
                    ...s,
                    status: "error",
                    error: "We couldn't load your expenses, so balances can't be worked out right now.",
                }));
                return;
            }
            const expenses = expRes.value;
            setSidebarStats(computeSidebarStats(expenses));
            setState({
                status: "ready",
                error: null,
                expenses,
                friends: friendRes.status === "fulfilled" ? friendRes.value : [],
                groups: groupRes.status === "fulfilled" ? groupRes.value.groups : [],
                groupMirror: groupRes.status === "fulfilled" ? groupRes.value.mirror : [],
                partial,
            });
        });

        return () => {
            cancelled = true;
        };
        // setSidebarStats is stable for the life of the shell.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [me, nonce]);

    return { me, reload, ...state };
}
