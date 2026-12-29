/**
 * 移动端贴底操作栏：必须渲染到布局层挂载点（#mobile-action-host），
 * 而不是留在页面滚动容器内 —— 否则 iOS 下会被 fixed 包含块裁切。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import MobileActionBar from '../MobileActionBar.vue'

const stubPage = () =>
  defineComponent({
    components: { MobileActionBar },
    setup() {
      return () =>
        h('div', { class: 'page-scroll' }, [
          h(MobileActionBar, null, {
            default: () => h('button', { class: 'stub-action' }, '生成批次')
          })
        ])
    }
  })

describe('MobileActionBar', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    const host = document.createElement('div')
    host.id = 'mobile-action-host'
    document.body.appendChild(host)
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('内容渲染到布局层挂载点，不留在页面容器内', () => {
    const wrapper = mount(stubPage(), { attachTo: document.body })

    const host = document.getElementById('mobile-action-host')!
    expect(host.querySelector('.mobile-action-bar')).not.toBeNull()
    expect(host.querySelector('.stub-action')).not.toBeNull()
    // 页面滚动容器内不含操作栏本身
    expect(wrapper.find('.page-scroll .mobile-action-bar').exists()).toBe(false)

    wrapper.unmount()
    expect(host.querySelector('.mobile-action-bar')).toBeNull()
  })
})
