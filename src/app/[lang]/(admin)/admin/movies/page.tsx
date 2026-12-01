import { redirect } from 'next/navigation';
import { adminGetMovies } from '@/actions/admin/movie-actions';
import { requirePermission } from '@/lib/auth/permissions';
import MoviesClient from './movies-client';

/** 后台影视列表每页条数；前后端翻页都按这个值请求 */
const PAGE_SIZE = 9;

export default async function MoviesAdminPage() {
  const permissionCheck = await requirePermission('movies:read');
  if (!permissionCheck.allowed) {
    redirect('/admin?toast=unauthorized&message=无权限访问影视管理');
  }

  const result = await adminGetMovies({ page: 1, pageSize: PAGE_SIZE });
  const initialPage: MoviePage = result.success
    ? result.data
    : {
        items: [],
        currentPage: 1,
        totalPages: 0,
        totalItems: 0,
        tags: [],
      };

  return <MoviesClient initialPage={initialPage} pageSize={PAGE_SIZE} />;
}
