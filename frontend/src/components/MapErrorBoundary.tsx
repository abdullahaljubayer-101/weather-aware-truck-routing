import { Component, type ReactNode } from 'react'

interface State {
  failed: boolean
}

/** Keeps the route table usable if the map code fails to download or start. */
export class MapErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="map-placeholder" role="alert">
        <p>The map could not be loaded. The route comparison still works.</p>
        <button type="button" className="link-button" onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    )
  }
}
