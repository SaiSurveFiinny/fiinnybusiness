"use client";

import { useAuth } from "@/components/AuthProvider";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Loader2, ArrowLeft } from "lucide-react";
import Link from "next/link";
import PartnerSharingScreen from "@/components/screens/PartnerSharingScreen";
import { AuthService } from "@/lib/services/AuthService";
import { UserProfile } from "@/lib/models/UserProfile";

export default function SharingPage() {
    const { user, loading } = useAuth();
    const router = useRouter();
    const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
    const [isLoadingProfile, setIsLoadingProfile] = useState(true);

    useEffect(() => {
        if (!loading && !user) {
            router.push("/login");
        } else if (user) {
            fetchProfile();
        }
    }, [user, loading, router]);

    const fetchProfile = async () => {
        if (!user) return;
        try {
            const profile = await AuthService.getUserProfile(user.phoneNumber || user.uid);
            setUserProfile(profile);
        } catch (error) {
            console.error("Error fetching profile:", error);
        } finally {
            setIsLoadingProfile(false);
        }
    };

    if (loading || isLoadingProfile) {
        return (
            <div className="py-24 flex items-center justify-center">
                <Loader2 className="w-8 h-8 text-teal-600 animate-spin" />
            </div>
        );
    }

    if (!user || !userProfile) return null;

    // Header + sidebar come from app/dashboard/layout.tsx (DashboardShell).
    return (
        <div className="space-y-8">
            <div className="flex items-center space-x-4 mb-6">
                <Link href="/dashboard" className="p-2 hover:bg-slate-100 rounded-full transition-colors">
                    <ArrowLeft className="w-6 h-6 text-slate-600" />
                </Link>
                <h1 className="text-3xl font-bold text-slate-900">Partner Sharing</h1>
            </div>

            <PartnerSharingScreen
                userProfile={userProfile}
                onUpdateProfile={fetchProfile}
            />
        </div>
    );
}
