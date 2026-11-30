import React from 'react';
import { Filter, MapPin, RotateCcw } from 'lucide-react';
import type { JobFacetCounts, JobFilterState } from '@shared/types';

interface JobFilterSidebarProps {
  filters: JobFilterState;
  facets: JobFacetCounts;
  onChange: (next: JobFilterState) => void;
  onReset: () => void;
}

const FACET_GROUPS: Array<{
  key: keyof JobFacetCounts;
  filterKey: keyof Omit<JobFilterState, 'locationQuery'>;
  label: string;
}> = [
  { key: 'workplace_type', filterKey: 'workplaceTypes', label: 'Workplace' },
  { key: 'department', filterKey: 'departments', label: 'Department' },
  { key: 'seniority_level', filterKey: 'seniorityLevels', label: 'Seniority' },
  { key: 'employment_type', filterKey: 'employmentTypes', label: 'Employment Type' },
  { key: 'country_region', filterKey: 'countryRegions', label: 'Country / Region' }
];

export const JobFilterSidebar: React.FC<JobFilterSidebarProps> = ({
  filters,
  facets,
  onChange,
  onReset
}) => {
  const activeCount =
    filters.workplaceTypes.length +
    filters.seniorityLevels.length +
    filters.employmentTypes.length +
    filters.departments.length +
    filters.countryRegions.length +
    (filters.locationQuery.trim() ? 1 : 0);

  const toggleValue = (filterKey: keyof Omit<JobFilterState, 'locationQuery'>, val: string) => {
    const current = filters[filterKey];
    const next = current.includes(val) ? current.filter((v) => v !== val) : [...current, val];
    onChange({ ...filters, [filterKey]: next });
  };

  return (
    <aside className="w-64 shrink-0 bg-white rounded-2xl border border-amber-200/80 p-4 space-y-5 h-fit sticky top-4">
      <div className="flex items-center justify-between border-b border-amber-100 pb-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-900 uppercase tracking-wider">
          <Filter className="w-3.5 h-3.5 text-amber-600" />
          Filters {activeCount > 0 ? `(${activeCount})` : ''}
        </div>
        {activeCount > 0 && (
          <button
            type="button"
            onClick={onReset}
            className="text-[11px] font-semibold text-amber-700 hover:text-amber-900 flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        )}
      </div>

      <div>
        <label className="block text-[11px] font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
          Location Contains
        </label>
        <div className="relative">
          <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={filters.locationQuery}
            onChange={(e) => onChange({ ...filters, locationQuery: e.target.value })}
            placeholder="e.g. San Francisco, London"
            className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 focus:outline-none focus:border-amber-500"
          />
        </div>
      </div>

      {FACET_GROUPS.map((group) => {
        const counts = facets[group.key] || {};
        const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        const selected = filters[group.filterKey];

        return (
          <div key={group.key} className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
              {group.label}
            </div>
            {entries.length === 0 ? (
              <div className="text-[11px] text-slate-400 italic">No facet data yet</div>
            ) : (
              <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                {entries.map(([val, cnt]) => {
                  const isChecked = selected.includes(val);
                  return (
                    <label
                      key={val}
                      className="flex items-center justify-between gap-2 text-xs text-slate-700 hover:text-slate-900 py-0.5 cursor-pointer"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleValue(group.filterKey, val)}
                          className="rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                        />
                        <span className="truncate">{val}</span>
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0">{cnt}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </aside>
  );
};
