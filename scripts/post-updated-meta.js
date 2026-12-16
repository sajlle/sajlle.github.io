'use strict';

hexo.extend.filter.register('theme_inject', injects => {
  injects.postMeta.raw('explicit-updated-at', `
  {%- if post.updated %}
    <span class="post-meta-item">
      <span class="post-meta-item-icon">
        <i class="far fa-calendar-check"></i>
      </span>
      <span class="post-meta-item-text">{{ __('post.edited') }}</span>
      <time title="{{ __('post.modified') + __('symbol.colon') + full_date(post.updated) }}"
            itemprop="dateModified"
            datetime="{{ moment(post.updated).format() }}">{{ full_date(post.updated) }}</time>
    </span>
  {%- endif %}
  `);
});
