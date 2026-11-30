import Papa from 'papaparse';
import { getServiceSupabase } from '../db.ts';

export async function generateJobsExportCsv(
  exportId: string,
  jobIds: string[],
  clientId: string | null
): Promise<void> {
  const supabase = getServiceSupabase();
  try {
    const allJobs: any[] = [];
    for (let i = 0; i < jobIds.length; i += 200) {
      const slice = jobIds.slice(i, i + 200);
      const { data } = await supabase
        .from('master_jobs')
        .select('*, master_companies(name, domain, linkedin_url, employee_range, industry, headquarters)')
        .in('id', slice);
      if (data) allJobs.push(...data);
    }

    const csvRows = allJobs.map((j) => ({
      Job_ID: j.linkedin_job_id || j.id,
      Job_Title: j.title || '',
      Company: j.master_companies?.name || j.company_name || '',
      Company_Domain: j.master_companies?.domain || '',
      Company_Size: j.master_companies?.employee_range || '',
      Industry: j.master_companies?.industry || '',
      Location: j.location || '',
      Workplace_Type: j.workplace_type || '',
      Seniority: j.seniority_level || '',
      Department: j.department || '',
      Employment_Type: j.employment_type || '',
      Region: j.country_region || '',
      Posted_Date: j.posted_date || '',
      Applicants: j.applicants || '',
      Poster_Name: j.job_poster?.name || '',
      Poster_URL: j.job_poster?.profile_url || '',
      Job_URL: j.job_url || '',
      Description: (j.description || '').slice(0, 1500)
    }));

    const csvText = '\uFEFF' + Papa.unparse(csvRows);

    await supabase
      .from('client_exports')
      .update({
        status: 'completed',
        row_count: csvRows.length,
        csv_content: csvText,
        completed_at: new Date().toISOString()
      })
      .eq('id', exportId);
  } catch (err: any) {
    await supabase
      .from('client_exports')
      .update({
        status: 'failed',
        error_message: err?.message || 'CSV export failed'
      })
      .eq('id', exportId);
  }
  void clientId;
}
