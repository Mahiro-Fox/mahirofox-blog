package service

import (
	"context"
	"errors"
	"strings"
	"time"

	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
)

// ListViewerModels 列出预览器模型（enabledOnly 供公开接口使用）
func ListViewerModels(ctx context.Context, store repository.Store, enabledOnly bool) ([]model.ViewerModel, error) {
	return store.ListViewerModels(ctx, enabledOnly)
}

// GetViewerModel 查询单个模型
func GetViewerModel(ctx context.Context, store repository.Store, slug string) (*model.ViewerModel, error) {
	return store.GetViewerModel(ctx, slug)
}

// CreateViewerModel 创建模型（含必填校验与 slug 唯一性检查）
func CreateViewerModel(ctx context.Context, store repository.Store, input model.ViewerModelInput) (*model.ViewerModel, error) {
	slug := strings.TrimSpace(input.Slug)
	if err := validateSlug(slug); err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.Name) == "" {
		return nil, errors.New("模型名称不能为空")
	}
	if strings.TrimSpace(input.URL) == "" {
		return nil, errors.New("模型地址不能为空")
	}

	if _, err := store.GetViewerModel(ctx, slug); err == nil {
		return nil, errors.New("该 slug 已存在，请换一个")
	} else if !errors.Is(err, repository.ErrViewerModelNotFound) {
		return nil, err
	}

	m := buildViewerModelFromInput(slug, input)
	if err := store.CreateViewerModel(ctx, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// UpdateViewerModel 更新模型（部分字段）
func UpdateViewerModel(ctx context.Context, store repository.Store, slug string, input model.ViewerModelUpdate) (*model.ViewerModel, error) {
	if _, err := store.GetViewerModel(ctx, slug); err != nil {
		return nil, err
	}
	if input.Name != nil && strings.TrimSpace(*input.Name) == "" {
		return nil, errors.New("模型名称不能为空")
	}
	if input.URL != nil && strings.TrimSpace(*input.URL) == "" {
		return nil, errors.New("模型地址不能为空")
	}

	patch := buildViewerModelPatch(input)
	if viewerModelPatchIsEmpty(patch) {
		return store.GetViewerModel(ctx, slug)
	}

	now := time.Now()
	patch.UpdatedAt = &now
	if err := store.UpdateViewerModel(ctx, slug, patch); err != nil {
		return nil, err
	}
	return store.GetViewerModel(ctx, slug)
}

// DeleteViewerModel 删除模型
func DeleteViewerModel(ctx context.Context, store repository.Store, slug string) error {
	return store.DeleteViewerModel(ctx, slug)
}

// IncrementViewerModelAssetsVersion 预设文件变更后自增版本号
func IncrementViewerModelAssetsVersion(ctx context.Context, store repository.Store, slug string) (int, error) {
	return store.IncrementViewerModelAssetsVersion(ctx, slug)
}

// validateSlug 只允许字母、数字、连字符、下划线，避免被当成路径拼接
func validateSlug(slug string) error {
	if slug == "" {
		return errors.New("slug 不能为空")
	}
	if len(slug) > 64 {
		return errors.New("slug 不能超过 64 个字符")
	}
	for _, r := range slug {
		isLetter := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
		isDigit := r >= '0' && r <= '9'
		if !isLetter && !isDigit && r != '-' && r != '_' {
			return errors.New("slug 只能包含字母、数字、连字符和下划线")
		}
	}
	return nil
}

// buildViewerModelFromInput 将输入转为模型
func buildViewerModelFromInput(slug string, input model.ViewerModelInput) model.ViewerModel {
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	sortOrder := 0
	if input.SortOrder != nil {
		sortOrder = *input.SortOrder
	}
	now := time.Now()
	return model.ViewerModel{
		Slug:              slug,
		Name:              strings.TrimSpace(input.Name),
		URL:               strings.TrimSpace(input.URL),
		BundleURL:         strings.TrimSpace(input.BundleURL),
		ThumbnailURL:      strings.TrimSpace(input.ThumbnailURL),
		RotationY:         input.RotationY,
		PivotNode:         strings.TrimSpace(input.PivotNode),
		InteractiveChains: model.ViewerChains(nonNilStrings(input.InteractiveChains)),
		Parts:             model.ViewerParts(nonNilParts(input.Parts)),
		Animations:        model.ViewerAnimations(nonNilAnimations(input.Animations)),
		PresetsURL:        strings.TrimSpace(input.ExpressionPresetsURL),
		PresetsPrefix:     strings.TrimSpace(input.ExpressionPresetsPrefix),
		Enabled:           enabled,
		SortOrder:         sortOrder,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
}

// buildViewerModelPatch 构造类型化更新补丁
func buildViewerModelPatch(input model.ViewerModelUpdate) *model.ViewerModelPatch {
	patch := &model.ViewerModelPatch{}
	if input.Name != nil {
		v := strings.TrimSpace(*input.Name)
		patch.Name = &v
	}
	if input.URL != nil {
		v := strings.TrimSpace(*input.URL)
		patch.URL = &v
	}
	if input.BundleURL != nil {
		v := strings.TrimSpace(*input.BundleURL)
		patch.BundleURL = &v
	}
	if input.ThumbnailURL != nil {
		v := strings.TrimSpace(*input.ThumbnailURL)
		patch.ThumbnailURL = &v
	}
	if input.RotationY.Set {
		if input.RotationY.Value == nil {
			patch.ClearRotationY = true
		} else {
			patch.RotationY = input.RotationY.Value
		}
	}
	if input.PivotNode != nil {
		v := strings.TrimSpace(*input.PivotNode)
		patch.PivotNode = &v
	}
	if input.InteractiveChains != nil {
		v := model.ViewerChains(nonNilStrings(input.InteractiveChains))
		patch.InteractiveChains = &v
	}
	if input.Parts != nil {
		v := model.ViewerParts(nonNilParts(input.Parts))
		patch.Parts = &v
	}
	if input.Animations != nil {
		v := model.ViewerAnimations(nonNilAnimations(input.Animations))
		patch.Animations = &v
	}
	if input.ExpressionPresetsURL != nil {
		v := strings.TrimSpace(*input.ExpressionPresetsURL)
		patch.PresetsURL = &v
	}
	if input.ExpressionPresetsPrefix != nil {
		v := strings.TrimSpace(*input.ExpressionPresetsPrefix)
		patch.PresetsPrefix = &v
	}
	if input.Enabled != nil {
		patch.Enabled = input.Enabled
	}
	if input.SortOrder != nil {
		patch.SortOrder = input.SortOrder
	}
	return patch
}

func viewerModelPatchIsEmpty(p *model.ViewerModelPatch) bool {
	return p.Name == nil && p.URL == nil && p.BundleURL == nil &&
		p.ThumbnailURL == nil && p.RotationY == nil && !p.ClearRotationY &&
		p.PivotNode == nil && p.InteractiveChains == nil &&
		p.Parts == nil && p.Animations == nil && p.PresetsURL == nil &&
		p.PresetsPrefix == nil && p.Enabled == nil && p.SortOrder == nil
}

func nonNilStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func nonNilParts(values []model.ViewerPart) []model.ViewerPart {
	if values == nil {
		return []model.ViewerPart{}
	}
	return values
}

func nonNilAnimations(values []model.ViewerAnimation) []model.ViewerAnimation {
	if values == nil {
		return []model.ViewerAnimation{}
	}
	return values
}
