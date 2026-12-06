import { describe, it, expect, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { ActionSheet } from 'vant'
import UsageGuideButton from '../UsageGuideButton.vue'
import { HOME_USAGE_GUIDE } from '../usageGuides'

const global = {
  components: {
    'van-action-sheet': ActionSheet,
  },
}

describe('UsageGuideButton', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('渲染带无障碍标签的 i 图标按钮', () => {
    const wrapper = mount(UsageGuideButton, { props: HOME_USAGE_GUIDE, global })
    const button = wrapper.get('button')

    expect(button.attributes('aria-label')).toBe(`${HOME_USAGE_GUIDE.title}使用说明`)
    expect(button.attributes('aria-haspopup')).toBe('dialog')
    expect(wrapper.get('.usage-guide__icon').text()).toBe('i')
  })

  it('点击后打开说明弹层并展示全部章节', async () => {
    const wrapper = mount(UsageGuideButton, {
      props: HOME_USAGE_GUIDE,
      global,
      attachTo: document.body,
    })

    await wrapper.get('button').trigger('click')
    await nextTick()
    await nextTick()

    const text = document.body.textContent || ''
    expect(text).toContain(HOME_USAGE_GUIDE.title)
    expect(text).toContain(HOME_USAGE_GUIDE.intro)
    for (const section of HOME_USAGE_GUIDE.sections) {
      expect(text).toContain(section.heading)
      for (const item of section.items) {
        expect(text).toContain(item)
      }
    }

    // 弹层必须挂到 body，而不是留在页面 header / 滚动容器内被裁剪
    const sheet = document.body.querySelector('.usage-guide-sheet') as HTMLElement | null
    expect(sheet).not.toBeNull()
    expect(wrapper.element.contains(sheet)).toBe(false)
    expect(sheet?.style.zIndex).toBe('3000')
  })
})
