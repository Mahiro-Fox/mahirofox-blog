package repository

import (
	"context"
	"errors"
	"fmt"

	"gorm.io/gorm"

	"mahirofox-blog/backend-go/internal/model"
)

// ErrViewerModelNotFound 预览器模型不存在
var ErrViewerModelNotFound = errors.New("viewer model not found")

// ListViewerModels 列出预览器模型，按 sort_order 升序；enabledOnly 为 true 时只返回启用的。
func (s *GormStore) ListViewerModels(ctx context.Context, enabledOnly bool) ([]model.ViewerModel, error) {
	items := make([]model.ViewerModel, 0, 8)
	qb := s.db.WithContext(ctx).Model(&model.ViewerModel{})
	if enabledOnly {
		qb = qb.Where("enabled = ?", true)
	}
	if err := qb.Order("sort_order ASC, id ASC").Find(&items).Error; err != nil {
		return nil, fmt.Errorf("list viewer models: %w", err)
	}
	return items, nil
}

// GetViewerModel 按 slug 查询模型
func (s *GormStore) GetViewerModel(ctx context.Context, slug string) (*model.ViewerModel, error) {
	var m model.ViewerModel
	if err := s.db.WithContext(ctx).First(&m, "slug = ?", slug).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrViewerModelNotFound
		}
		return nil, fmt.Errorf("get viewer model: %w", err)
	}
	return &m, nil
}

// CreateViewerModel 创建模型
func (s *GormStore) CreateViewerModel(ctx context.Context, m *model.ViewerModel) error {
	if err := s.db.WithContext(ctx).Create(m).Error; err != nil {
		return fmt.Errorf("create viewer model: %w", err)
	}
	return nil
}

// UpdateViewerModel 按 slug 部分更新（nil 指针字段不更新；支持显式清空 rotation_y）
func (s *GormStore) UpdateViewerModel(ctx context.Context, slug string, patch *model.ViewerModelPatch) error {
	updates := map[string]any{}
	if patch.Name != nil {
		updates["name"] = *patch.Name
	}
	if patch.URL != nil {
		updates["url"] = *patch.URL
	}
	if patch.BundleURL != nil {
		updates["bundle_url"] = *patch.BundleURL
	}
	if patch.ThumbnailURL != nil {
		updates["thumbnail_url"] = *patch.ThumbnailURL
	}
	if patch.RotationY != nil {
		updates["rotation_y"] = *patch.RotationY
	}
	if patch.ClearRotationY {
		updates["rotation_y"] = nil
	}
	if patch.PivotNode != nil {
		updates["pivot_node"] = *patch.PivotNode
	}
	if patch.InteractiveChains != nil {
		updates["interactive_chains"] = *patch.InteractiveChains
	}
	if patch.Parts != nil {
		updates["parts"] = *patch.Parts
	}
	if patch.Animations != nil {
		updates["animations"] = *patch.Animations
	}
	if patch.PresetsURL != nil {
		updates["presets_url"] = *patch.PresetsURL
	}
	if patch.PresetsPrefix != nil {
		updates["presets_prefix"] = *patch.PresetsPrefix
	}
	if patch.Enabled != nil {
		updates["enabled"] = *patch.Enabled
	}
	if patch.SortOrder != nil {
		updates["sort_order"] = *patch.SortOrder
	}
	if patch.UpdatedAt != nil {
		updates["updated_at"] = *patch.UpdatedAt
	}

	result := s.db.WithContext(ctx).
		Model(&model.ViewerModel{}).
		Where("slug = ?", slug).
		Updates(updates)
	if result.Error != nil {
		return fmt.Errorf("update viewer model: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return ErrViewerModelNotFound
	}
	return nil
}

// DeleteViewerModel 按 slug 删除模型
func (s *GormStore) DeleteViewerModel(ctx context.Context, slug string) error {
	result := s.db.WithContext(ctx).Where("slug = ?", slug).Delete(&model.ViewerModel{})
	if result.Error != nil {
		return fmt.Errorf("delete viewer model: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return ErrViewerModelNotFound
	}
	return nil
}

// IncrementViewerModelAssetsVersion 自增 assets_version 并返回新值
func (s *GormStore) IncrementViewerModelAssetsVersion(ctx context.Context, slug string) (int, error) {
	var version int
	result := s.db.WithContext(ctx).Raw(
		"UPDATE viewer_models SET assets_version = assets_version + 1, updated_at = now() WHERE slug = ? RETURNING assets_version",
		slug,
	).Scan(&version)
	if result.Error != nil {
		return 0, fmt.Errorf("increment viewer model assets version: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return 0, ErrViewerModelNotFound
	}
	return version, nil
}
