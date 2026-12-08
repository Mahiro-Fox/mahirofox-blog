import { getDictionary } from '@/i18n/dictionary';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/model');
  return {
    title: dictionary['model.title'],
    description: dictionary['model.description'],
    keywords: dictionary['model.keywords'],
  };
};

export default function ModelViewerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
