import React, { useEffect, useRef, useState } from 'react';
import { CustomerLanguageSelect, PreviewLanguageProvider } from '../../i18n/customerLanguage';
import { Eye, RefreshCw } from 'lucide-react';
import { listCataloguePreviewCompanies, type CataloguePreviewCompany } from '../api';
import { CustomerCatalogView } from './CustomerCatalogView';
import { ErrorBlock, LoadingBlock } from '../RealWorkspace';
import { useInternalLanguage } from '../internalLanguage';

export const CataloguePreviewView: React.FC = () => {
  const { t } = useInternalLanguage();
  const [companies, setCompanies] = useState<CataloguePreviewCompany[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const load = () => {
    const request = ++generation.current;
    setLoading(true);
    setError('');
    setCompanyId('');
    listCataloguePreviewCompanies().then(rows => {
      if (request === generation.current) setCompanies(rows);
    }).catch((err: Error) => {
      if (request === generation.current) setError(err.message);
    }).finally(() => {
      if (request === generation.current) setLoading(false);
    });
  };
  useEffect(() => { load(); return () => { generation.current += 1; }; }, []);
  if (loading) return <LoadingBlock label="Loading preview companies…" />;
  if (error) return <ErrorBlock message={error} onRetry={load} />;
  return <section data-testid="catalogue-preview" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-orange-200 bg-orange-50 p-4">
      <Eye className="h-5 w-5 text-orange-700" />
      <div className="min-w-0 flex-1">
        <h2 className="font-bold text-orange-950">{t('Customer view · Read-only', '客户视角 · 只读预览')}</h2>
        <p className="text-xs text-orange-900">{t('Your administrator session stays active. No cart or order writes. Current reference prices only; tier pricing is not implemented yet.', '保持管理员身份，不写入购物车或订单。目前展示真实参考价，等级价格尚未实现。')}</p>
      </div>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-orange-950">
        {t('Customer company', '客户企业')}
        <select data-testid="preview-company" value={companyId} onChange={e => setCompanyId(e.target.value)} className="min-h-10 max-w-full rounded-lg border border-orange-200 bg-white px-2 text-sm">
          <option value="">{t('Select an active company', '请选择启用的客户企业')}</option>
          {companies.map(company => <option key={company.id} value={company.id}>{company.code} · {company.name}</option>)}
        </select>
      </label>
      <button type="button" data-testid="preview-refresh" disabled={!companyId} onClick={() => setRevision(r => r + 1)} className="fo-btn flex min-h-10 items-center gap-2 disabled:opacity-40"><RefreshCw className="h-4 w-4" />{t('Refresh catalogue', '刷新产品')}</button>
    </div>
    {companyId ? <PreviewLanguageProvider><div className="flex justify-end"><CustomerLanguageSelect /></div><CustomerCatalogView key={`${companyId}:${revision}`} previewCompanyId={companyId} /></PreviewLanguageProvider> : <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">{companies.length ? t('Select a company to preview its authorised catalogue.', '选择客户企业，查看其授权商品目录。') : t('No active customer companies.', '暂无启用的客户企业。')}</p>}
  </section>;
};
