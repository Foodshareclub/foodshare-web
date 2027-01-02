"use client";

import { useCallback, useEffect, useState } from "react";

import { RepoEditForm } from "./components/RepoEditForm";
import { RepoListCard } from "./components/RepoListCard";
import type { RepoConfig, RepoFormData } from "./components/types";

export default function ReposPage() {
  const [configs, setConfigs] = useState<RepoConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [formData, setFormData] = useState<RepoFormData>({
    full_name: "",
    enabled: true,
    auto_review: true,
    categories: ["security", "bug", "performance"],
    ignore_paths: [],
    custom_instructions: "",
  });

  const loadConfigs = useCallback(() => {
    fetch("/api/admin/repos/config")
      .then((r) => r.json())
      .then((data) => {
        setConfigs(data.configs || []);
        setLoading(false);
      })
      .catch(() => {
        setConfigs([]);
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    loadConfigs();
  }, [loadConfigs]);

  const handleSave = async () => {
    if (!formData.full_name?.includes("/")) return;
    setLoading(true);
    try {
      const res = await fetch("/api/admin/repos/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      if (res.ok) {
        loadConfigs();
        setEditing(null);
        setFormData({
          full_name: "",
          enabled: true,
          auto_review: true,
          categories: ["security", "bug", "performance"],
          ignore_paths: [],
          custom_instructions: "",
        });
      } else {
        alert(`Failed to save: ${data.error || "Unknown error"}`);
      }
    } catch {
      alert("Error saving repository configuration");
    } finally {
      setLoading(false);
    }
  };

  const _handleDelete = async (fullName: string) => {
    if (!confirm(`Delete repository ${fullName}?`)) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/repos/config?full_name=${fullName}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (res.ok) {
        loadConfigs();
      } else {
        alert(`Failed to delete: ${data.error || "Unknown error"}`);
      }
    } catch {
      alert("Error deleting repository");
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-zinc-500">Loading repositories...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <RepoListCard configs={configs} onConnectNew={() => setEditing("new")} />

      {/* Edit Form */}
      {editing && (
        <RepoEditForm
          formData={formData}
          loading={loading}
          onFullNameChange={(value) => setFormData({ ...formData, full_name: value })}
          onAutoReviewChange={(enabled) => setFormData({ ...formData, auto_review: enabled })}
          onCategoriesChange={(categories) => setFormData({ ...formData, categories })}
          onIgnorePathsChange={(paths) => setFormData({ ...formData, ignore_paths: paths })}
          onCustomInstructionsChange={(value) => setFormData({ ...formData, custom_instructions: value })}
          onSubmit={handleSave}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  );
}
