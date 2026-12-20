export function BrandLoading({ label, variant = 'page' }: {
  label: string;
  variant?: 'page' | 'splash' | 'compact';
}) {
  return <div className={`brand-loading brand-loading--${variant}`} role="status">
    <img src="/ridensync-loading.svg" alt="" width="320" height="210"/>
    <span>{label}</span>
  </div>;
}
