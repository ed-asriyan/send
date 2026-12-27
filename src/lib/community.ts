import type { XftpSendApp } from './app';
import { XftpServerAddress } from './models';

// Base Supabase REST URL, e.g. "https://<project>.supabase.co/rest/v1"
const SUPABASE_REST_URL = import.meta.env.VITE_COMMUNITY_SERVERS_URL;

const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

// Policy for which community servers get surfaced.
const REQUIRED_PROTOCOL = 'xftp';
const MIN_UPTIME_7D = 0.9;
const SERVER_LIMIT = 1000;

interface ServerSummaryRow {
    identity: string;
    host: string;
}

export class CommunityServersManager {
    private useCommunityServers = true;
    private activeCommunityServers: string[] = [];

    constructor(private app: XftpSendApp) {
        this.useCommunityServers = this.loadState();
        this.activeCommunityServers = this.loadServersState();
    }

    private loadState(): boolean {
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("xftp-use-community");
                if (saved) {
                    return JSON.parse(saved) === true;
                }
            }
        } catch (e) {}
        return true;
    }

    private loadServersState(): string[] {
        try {
            if (typeof localStorage !== "undefined") {
                const saved = localStorage.getItem("xftp-community-added");
                if (saved) {
                    return JSON.parse(saved);
                }
            }
        } catch (e) {}
        return [];
    }

    private saveState(): void {
        try {
            if (typeof localStorage !== "undefined") {
                localStorage.setItem("xftp-use-community", JSON.stringify(this.useCommunityServers));
                localStorage.setItem("xftp-community-added", JSON.stringify(this.activeCommunityServers));
            }
        } catch (e) {}
    }

    get isEnabled(): boolean {
        return this.useCommunityServers;
    }

    get serversList(): string[] {
        return this.activeCommunityServers;
    }

    async setEnabled(enabled: boolean): Promise<void> {
        this.useCommunityServers = enabled;
        this.saveState();
    }

    clear(): void {
        for (const addrStr of this.activeCommunityServers) {
            try {
                this.app.removeServer(XftpServerAddress.create(addrStr));
            } catch (e) {}
        }
        this.activeCommunityServers = [];
        this.saveState();
    }

    private async fetchTable<T>(path: string, params: Record<string, string>): Promise<T[]> {
        const url = new URL(`${SUPABASE_REST_URL}/${path}`);
        for (const [key, value] of Object.entries(params)) {
            url.searchParams.set(key, value);
        }
        const response = await fetch(url.toString(), {
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'authorization': `Bearer ${SUPABASE_ANON_KEY}`
            }
        });
        if (!response.ok) {
            throw new Error(`Community servers request failed: ${response.status} ${await response.text()}`);
        }
        return response.json();
    }

    async refresh(): Promise<void> {
        try {
            if (!SUPABASE_ANON_KEY || !SUPABASE_REST_URL) {
                console.warn('Community servers configuration is incomplete.');
                return;
            }

            // The summary view carries each server's host, identity and latest check.
            const summaries = await this.fetchTable<ServerSummaryRow>('v_server_summaries', {
                select: 'identity,host',
                protocol: `eq.${REQUIRED_PROTOCOL}`,
                status: 'eq.true',
                info_page_available: 'eq.true',
                uptime7: `gte.${MIN_UPTIME_7D}`,
                order: 'uptime7.desc',
                limit: String(SERVER_LIMIT)
            });

            const newServers: string[] = [];
            const newServerSet = new Set<string>();

            for (const { identity, host } of summaries) {
                try {
                    const addrStr = `xftp://${identity}@${host}`;
                    const addr = XftpServerAddress.create(addrStr);
                    newServers.push(addrStr);
                    newServerSet.add(addrStr);

                    if (!this.app.listServers().find(srv => srv.server.address === addrStr)) {
                        // Launch the addition dynamically so it doesn't block the loop sequentially
                        this.app.addServer(addr).catch(() => {});
                    }
                } catch {
                    // ignore parse errors
                }
            }

            for (const oldAddrStr of this.activeCommunityServers) {
                if (!newServerSet.has(oldAddrStr)) {
                    try {
                        this.app.removeServer(XftpServerAddress.create(oldAddrStr));
                    } catch (e) {}
                }
            }

            this.activeCommunityServers = newServers;
            this.saveState();
        } catch (e) {
            console.error(e);
        }
    }
}
