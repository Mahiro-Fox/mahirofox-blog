import { getDictionary } from '@/i18n/dictionary';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/aurora');
  return {
    title: dictionary['aurora.title'],
    description: dictionary['aurora.description'],
    keywords: dictionary['aurora.keywords'],
  };
};

export default function AuroraLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
