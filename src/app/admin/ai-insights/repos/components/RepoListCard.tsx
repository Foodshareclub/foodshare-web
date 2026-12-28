"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import type { RepoConfig } from "./types";

interface RepoListCardProps {
  configs: RepoConfig[];
  onConnectNew: () => void;
}

export function RepoListCard({ configs, onConnectNew }: RepoListCardProps) {
  return (
    <Card className="bg-zinc-900 border-zinc-800">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-white text-base md:text-lg">Connected Repositories</CardTitle>
        <Button onClick={onConnectNew} className="bg-emerald-600 hover:bg-emerald-700 px-3 md:px-4 text-sm">
          + Connect Repository
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {configs.length === 0 ? (
          <div className="text-center py-8 text-zinc-500">
            <p>No repositories connected</p>
            <p className="text-sm mt-2">Add a repo above to enable AI code reviews</p>
          </div>
        ) : (
          <div className="space-y-3">
            {configs.map((config) => (
              <Card key={config.id} className="bg-zinc-800/50 border-zinc-800/50 hover:bg-zinc-800 transition-colors">
                <CardHeader className="flex flex-row items-center justify-between pb-1">
                  <div className="flex items-center gap-2">
                    <span className="text-white truncate">{config.full_name.split("/")[1]}</span>
                  </div>
                  <div className="text-end">
                    <Badge
                      variant="outline"
                      className={`text-sm ${config.enabled ? "border-emerald-500 text-emerald-400" : "border-zinc-600 text-zinc-400"}`}
                    >
                      {config.enabled ? "Active" : "Inactive"}
                    </Badge>
                    <Badge
                      variant="outline"
                      className={`text-sm ${config.auto_review ? "bg-emerald-500/20 text-emerald-400" : "text-zinc-400"}`}
                    >
                      {config.auto_review ? "On" : "Off"}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="text-sm">
                  <p className="text-zinc-400 mb-1">Focus Areas:</p>
                  <div className="flex flex-wrap gap-1">
                    {config.categories.map((cat: string) => (
                      <span key={cat} className="px-2 py-0.5 rounded bg-zinc-700 text-zinc-300 text-xs">
                        {cat}
                      </span>
                    ))}
                  </div>
                  <p className="text-zinc-400 mb-1">Ignore Paths:</p>
                  <div className="flex flex-wrap gap-1">
                    {config.ignore_paths.map((path: string) => (
                      <span key={path} className="px-2 py-0.5 rounded bg-zinc-700 text-zinc-300 text-xs">
                        {path}
                      </span>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
