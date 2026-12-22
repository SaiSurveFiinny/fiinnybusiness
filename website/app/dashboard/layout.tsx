import DashboardShell from "@/components/dashboard/DashboardShell";

// Every /dashboard/* route shares the app header + sidebar.
export default function DashboardLayout({ children }: { children: React.ReactNode }) {
    return <DashboardShell>{children}</DashboardShell>;
}
