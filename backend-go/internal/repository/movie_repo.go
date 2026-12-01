package repository

import (
	"context"
	"errors"
	"fmt"

	"gorm.io/gorm"

	"mahirofox-blog/backend-go/internal/model"
)

// ErrMovieNotFound 电影不存在
var ErrMovieNotFound = errors.New("movie not found")

// 电影列表单页最大条数
const movieMaxPageSize = 60

// applyMovieFilters 把筛选条件套到 GORM 链上（纯函数，调用方可重复调用以复用条件）
func applyMovieFilters(qb *gorm.DB, q model.MovieQuery) *gorm.DB {
	if q.Search != "" {
		like := "%" + q.Search + "%"
		qb = qb.Where(
			"LOWER(title) LIKE LOWER(?) OR LOWER(summary) LIKE LOWER(?)",
			like, like,
		)
	}
	if q.Tag != "" {
		qb = qb.Where("? = ANY(tags)", q.Tag)
	}
	return qb
}

// ListMovies 列出电影，支持 search/tag 过滤与分页，按 created_at 倒序。
// PageSize 为 0 时不分页（后台、sitemap、agent 用）。
func (s *GormStore) ListMovies(ctx context.Context, q model.MovieQuery) (*model.MoviePage, error) {
	var total int64
	if err := applyMovieFilters(s.db.WithContext(ctx).Model(&model.Movie{}), q).
		Count(&total).Error; err != nil {
		return nil, fmt.Errorf("count movies: %w", err)
	}

	page, pageSize := q.Page, q.PageSize
	totalPages := 1
	if pageSize > 0 {
		if page < 1 {
			page = 1
		}
		if pageSize > movieMaxPageSize {
			pageSize = movieMaxPageSize
		}
		totalPages = int((total + int64(pageSize) - 1) / int64(pageSize))
		if totalPages < 1 {
			totalPages = 1
		}
		// 页码越界时夹到最后一页，避免返回空列表但页码显示成中间页
		if page > totalPages {
			page = totalPages
		}
	} else {
		page = 1
	}

	items := make([]model.Movie, 0, 24)
	listQuery := applyMovieFilters(s.db.WithContext(ctx).Model(&model.Movie{}), q)
	if pageSize > 0 {
		listQuery = listQuery.Offset((page - 1) * pageSize).Limit(pageSize)
	}
	if err := listQuery.Order("created_at DESC").Find(&items).Error; err != nil {
		return nil, fmt.Errorf("list movies: %w", err)
	}

	// 标签全集随列表一起返回，省掉一次「标签下拉专用」请求
	var tags []string
	if err := s.db.WithContext(ctx).
		Raw("SELECT DISTINCT unnest(tags) AS tag FROM movies ORDER BY tag").
		Scan(&tags).Error; err != nil {
		return nil, fmt.Errorf("list movie tags: %w", err)
	}
	if tags == nil {
		tags = []string{}
	}

	return &model.MoviePage{
		Items:       items,
		CurrentPage: page,
		TotalPages:  totalPages,
		TotalItems:  total,
		Tags:        tags,
	}, nil
}

// GetMovie 按 ID 查询单部电影
func (s *GormStore) GetMovie(ctx context.Context, id string) (*model.Movie, error) {
	var m model.Movie
	if err := s.db.WithContext(ctx).First(&m, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrMovieNotFound
		}
		return nil, fmt.Errorf("get movie: %w", err)
	}
	return &m, nil
}

// CreateMovie 创建电影
func (s *GormStore) CreateMovie(ctx context.Context, m *model.Movie) error {
	if err := s.db.WithContext(ctx).Create(m).Error; err != nil {
		return fmt.Errorf("create movie: %w", err)
	}
	return nil
}

// UpdateMovie 按 ID 部分更新（类型化补丁，nil 指针字段不更新）
func (s *GormStore) UpdateMovie(ctx context.Context, id string, patch *model.MoviePatch) error {
	result := s.db.WithContext(ctx).
		Model(&model.Movie{}).
		Where("id = ?", id).
		Updates(patch)
	if result.Error != nil {
		return fmt.Errorf("update movie: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return ErrMovieNotFound
	}
	return nil
}

// DeleteMovie 按 ID 删除电影
func (s *GormStore) DeleteMovie(ctx context.Context, id string) error {
	result := s.db.WithContext(ctx).Where("id = ?", id).Delete(&model.Movie{})
	if result.Error != nil {
		return fmt.Errorf("delete movie: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return ErrMovieNotFound
	}
	return nil
}
