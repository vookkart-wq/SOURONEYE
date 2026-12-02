import React, { useState } from 'react';
import {
  Briefcase,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  Globe,
  Layers,
  MapPin,
  RotateCcw,
  X
} from 'lucide-react';
import type { JobFacetCounts, JobFilterState } from '@shared/types';
import {
  COUNTRY_REGION_OPTIONS,
  DEPARTMENT_OPTIONS,
  EMPLOYMENT_TYPE_OPTIONS,
  SENIORITY_OPTIONS,
  WORKPLACE_OPTIONS
} from '@shared/classificationOptions';

interface JobFilterSidebarProps {
  filters: JobFilterState;
  facets: JobFacetCounts;
  onChange: (next: JobFilterState) => void;
  onReset: () => void;
  totalFilteredJobs?: number;
  isOpenMobile?: boolean;
  onCloseMobile?: () => void;
}

export const JobFilterSidebar: React.FC<JobFilterSidebarProps> = ({
  filters,
  facets,
  onChange,
  onReset,
  totalFilteredJobs,
  isOpenMobile = false,
  onCloseMobile
}) => {
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  const toggleSection = (section: string) => {
    setCollapsedSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  const activeFilterCount =
    filters.workplaceTypes.length +
    filters.seniorityLevels.length +
    filters.employmentTypes.length +
    filters.departments.length +
    filters.countryRegions.length +
    (filters.locationQuery.trim() ? 1 : 0);

  const toggleValue = (key: keyof Omit<JobFilterState, 'locationQuery'>, val: string) => {
    const current = filters[key];
    const next = current.includes(val) ? current.filter((v) => v !== val) : [...current, val];
    onChange({ ...filters, [key]: next });
  };

  const renderCheckboxGroup = (
    options: readonly string[],
    filterKey: keyof Omit<JobFilterState, 'locationQuery'>,
    facetKey: keyof JobFacetCounts
  ) => (
    <div className="space-y-1 mt-1">
      {options.map((option) => {
        const isChecked = filters[filterKey].includes(option);
        const count = facets[facetKey]?.[option] || 0;
        return (
          <label
            key={option}
            className={`flex items-center justify-between px-2 py-1 rounded-md text-xs cursor-pointer transition-colors ${
              isChecked
                ? 'bg-amber-50/80 text-[#D97706] font-semibold'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center space-x-2 min-w-0">
              <input
                type="checkbox"
                checked={isChecked}
                onChange={() => toggleValue(filterKey, option)}
                className="rounded border-amber-300 text-[#D97706] focus:ring-[#D97706] cursor-pointer"
              />
              <span className="truncate">{option}</span>
            </div>
            {count > 0 && (
              <span className="text-[10px] font-mono text-slate-400 shrink-0">
                {count.toLocaleString()}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );

  return (
    <>
      {isOpenMobile && onCloseMobile && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/30 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
        />
      )}
      <aside
        className={`
          w-72 shrink-0 bg-white border border-amber-200/80 shadow-xs flex flex-col
          transition-all duration-300 select-none
          ${
            isOpenMobile
              ? 'fixed inset-y-0 left-0 z-50 h-full rounded-none shadow-2xl p-2'
              : 'hidden lg:flex lg:h-fit lg:rounded-2xl'
          }
        `}
      >
        {/* Header */}
        <div className="p-4 border-b border-amber-200/80 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-2">
            <div className="w-7 h-7 rounded-lg bg-amber-500/10 flex items-center justify-center text-[#D97706]">
              <Filter className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm text-[#1E293B]">Filters</span>
                {activeFilterCount > 0 && (
                  <span className="px-1.5 py-0.2 text-[10px] font-bold font-mono bg-[#D97706] text-white rounded-full">
                    {activeFilterCount}
                  </span>
                )}
              </div>
              {totalFilteredJobs !== undefined && (
                <div className="text-[10px] font-mono text-slate-400">
                  {totalFilteredJobs.toLocaleString()} requisitions
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center space-x-1">
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={onReset}
                className="px-2 py-1 text-xs font-semibold text-[#D97706] hover:bg-amber-50 rounded-lg flex items-center gap-1 transition-colors cursor-pointer"
                title="Reset all filters"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
            {isOpenMobile && onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
                aria-label="Close filters"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Filter Sections Scroll Container */}
        <div
          className={`p-4 space-y-5 overflow-y-auto ${
            isOpenMobile ? 'flex-1' : 'max-h-[calc(100vh-220px)]'
          }`}
        >
          {/* 1. Location & Region */}
          <div className="border-b border-slate-100 pb-4">
            <button
              type="button"
              onClick={() => toggleSection('location')}
              className="w-full flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-700 hover:text-slate-900 cursor-pointer mb-2"
            >
              <span className="flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Location / Region</span>
              </span>
              {collapsedSections['location'] ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {!collapsedSections['location'] && (
              <div className="space-y-2 mt-2">
                <input
                  type="text"
                  placeholder="Filter by city, state, or metro..."
                  value={filters.locationQuery}
                  onChange={(e) => onChange({ ...filters, locationQuery: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#F8FAFC] border border-amber-200/80 rounded-lg focus:outline-none focus:border-[#D97706] focus:bg-white text-slate-800 placeholder:text-slate-400"
                />
                {renderCheckboxGroup(COUNTRY_REGION_OPTIONS, 'countryRegions', 'country_region')}
              </div>
            )}
          </div>

          {/* 2. Workplace Arrangement */}
          <div className="border-b border-slate-100 pb-4">
            <button
              type="button"
              onClick={() => toggleSection('workplace')}
              className="w-full flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-700 hover:text-slate-900 cursor-pointer mb-2"
            >
              <span className="flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Workplace Arrangement</span>
              </span>
              {collapsedSections['workplace'] ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {!collapsedSections['workplace'] &&
              renderCheckboxGroup(WORKPLACE_OPTIONS, 'workplaceTypes', 'workplace_type')}
          </div>

          {/* 3. Seniority Level */}
          <div className="border-b border-slate-100 pb-4">
            <button
              type="button"
              onClick={() => toggleSection('seniority')}
              className="w-full flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-700 hover:text-slate-900 cursor-pointer mb-2"
            >
              <span className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Seniority Level</span>
              </span>
              {collapsedSections['seniority'] ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {!collapsedSections['seniority'] &&
              renderCheckboxGroup(SENIORITY_OPTIONS, 'seniorityLevels', 'seniority_level')}
          </div>

          {/* 4. Employment Type */}
          <div className="border-b border-slate-100 pb-4">
            <button
              type="button"
              onClick={() => toggleSection('employment')}
              className="w-full flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-700 hover:text-slate-900 cursor-pointer mb-2"
            >
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Employment Type</span>
              </span>
              {collapsedSections['employment'] ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {!collapsedSections['employment'] &&
              renderCheckboxGroup(EMPLOYMENT_TYPE_OPTIONS, 'employmentTypes', 'employment_type')}
          </div>

          {/* 5. Department */}
          <div>
            <button
              type="button"
              onClick={() => toggleSection('department')}
              className="w-full flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-700 hover:text-slate-900 cursor-pointer mb-2"
            >
              <span className="flex items-center gap-1.5">
                <Briefcase className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Department</span>
              </span>
              {collapsedSections['department'] ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {!collapsedSections['department'] &&
              renderCheckboxGroup(DEPARTMENT_OPTIONS, 'departments', 'department')}
          </div>
        </div>
      </aside>
    </>
  );
};
