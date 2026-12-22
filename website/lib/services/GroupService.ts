import { db } from "@/lib/firebase";
import {
    getDocs,
    onSnapshot,
    doc,
    setDoc,
    collection,
    query,
    where
} from "firebase/firestore";
import { GroupModel } from "@/lib/models/GroupModel";

export class GroupService {
    static async getGroups(userId: string): Promise<GroupModel[]> {
        const q = query(collection(db, "groups"), where("memberPhones", "array-contains", userId));
        const snapshot = await getDocs(q);
        // fromData tolerates a missing createdAt (a bare `.toDate()` threw here
        // and took the whole transactions page down with it).
        return snapshot.docs.map(doc => GroupService.fromData(doc.id, doc.data()));
    }

    static streamGroups(userId: string, callback: (items: GroupModel[]) => void) {
        const q = query(collection(db, "groups"), where("memberPhones", "array-contains", userId));
        return onSnapshot(q, (snapshot) => {
            const items = snapshot.docs.map(doc => {
                const data = doc.data();
                return {
                    id: doc.id,
                    name: data.name || "",
                    memberPhones: data.memberPhones || [],
                    memberAvatars: data.memberAvatars,
                    memberDisplayNames: data.memberDisplayNames,
                    createdBy: data.createdBy || "",
                    createdAt: data.createdAt?.toDate ? data.createdAt.toDate() : (data.createdAt ? new Date(data.createdAt) : new Date()),
                    avatarUrl: data.avatarUrl
                } as GroupModel;
            });
            callback(items);
        });
    }

    /**
     * Groups the user belongs to, as the app shows them: the global `groups`
     * collection is the source of truth. The users/{me}/groups mirror is used
     * when that query fails, and to name groups that were deleted (the app's
     * deleteGroup removes the global doc but never clears the mirrors).
     */
    static async getGroupsForUser(userPhone: string): Promise<{ groups: GroupModel[]; mirror: GroupModel[] }> {
        const [globalRes, mirrorRes] = await Promise.allSettled([
            getDocs(query(collection(db, "groups"), where("memberPhones", "array-contains", userPhone))),
            getDocs(collection(db, "users", userPhone, "groups")),
        ]);
        const mirror = mirrorRes.status === "fulfilled"
            ? mirrorRes.value.docs.map(d => GroupService.fromData(d.id, d.data()))
            : [];
        if (globalRes.status === "fulfilled") {
            return { groups: globalRes.value.docs.map(d => GroupService.fromData(d.id, d.data())), mirror };
        }
        console.error("[GroupService] groups query failed; using the users/{me}/groups mirror", globalRes.reason);
        if (mirrorRes.status === "rejected") throw globalRes.reason;
        return { groups: mirror, mirror };
    }

    private static fromData(id: string, data: Record<string, any>): GroupModel {
        const created = data.createdAt;
        return {
            id,
            name: data.name || "",
            memberPhones: Array.isArray(data.memberPhones) ? data.memberPhones : [],
            memberAvatars: data.memberAvatars,
            memberDisplayNames: data.memberDisplayNames,
            createdBy: data.createdBy || "",
            createdAt: created?.toDate ? created.toDate() : (created ? new Date(created) : new Date(0)),
            avatarUrl: data.avatarUrl,
        };
    }

    static async createGroup(group: GroupModel): Promise<void> {
        const groupRef = doc(collection(db, "groups"));
        const groupWithId = { ...group, id: groupRef.id };
        await setDoc(groupRef, groupWithId);
    }
}
