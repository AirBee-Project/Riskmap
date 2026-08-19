import type { DefaultProps, LayerProps, UpdateParameters } from "@deck.gl/core";
import { Layer, picking, project32 } from "@deck.gl/core";
import { CubeGeometry, Model } from "@luma.gl/engine";

export type KasaneVoxelLayerProps<DataT = unknown> = LayerProps & {
  data: DataT;
};

const defaultProps: DefaultProps<KasaneVoxelLayerProps> = {
  data: null,
};

export class KasaneVoxelLayer<
  DataT = unknown,
  ExtraProps extends Record<string, unknown> = Record<string, unknown>,
> extends Layer<KasaneVoxelLayerProps<DataT> & ExtraProps> {
  static layerName = "KasaneVoxelLayer";
  static defaultProps = defaultProps;

  getShaders() {
    return super.getShaders({
      vs: `\
#version 300 es
#define SHADER_NAME kasane-voxel-layer-vs

in vec3 positions;
in vec3 normals;

// Instance attributes
in float instanceZs;
in float instanceXMin;
in float instanceXMax;
in float instanceYMin;
in float instanceYMax;
in float instanceFMin;
in float instanceFMax;
in vec4 instanceColors;
in vec3 instancePickingColors;

out vec4 vColor;

void main(void) {
  float z = instanceZs;
  float n = exp2(z);
  float lonPerTile = 360.0 / n;
  
  float minLon = -180.0 + lonPerTile * instanceXMin;
  float maxLon = -180.0 + lonPerTile * (instanceXMax + 1.0);
  
  float minLatRad = PI - (instanceYMax + 1.0) / n * 2.0 * PI;
  float maxLatRad = PI - instanceYMin / n * 2.0 * PI;
  
  float minLat = atan(sinh(minLatRad)) * 180.0 / PI;
  float maxLat = atan(sinh(maxLatRad)) * 180.0 / PI;
  
  float resolution = 33554432.0 / n;
  float minAlt = resolution * instanceFMin;
  float maxAlt = resolution * (instanceFMax + 1.0);

  vec3 boxMin = vec3(minLon, minLat, minAlt);
  vec3 boxMax = vec3(maxLon, maxLat, maxAlt);
  
  vec3 p = mix(boxMin, boxMax, positions * 0.5 + 0.5);

  vec3 projectedPosition = project_position(p);
  gl_Position = project_common_position_to_clipspace(vec4(projectedPosition, 1.0));

  vec3 normal = project_normal(normals);
  vec3 lightDir = normalize(vec3(1.0, 1.0, 2.0));
  float diffuse = max(dot(normal, lightDir), 0.2) + 0.3;

  picking_setPickingColor(instancePickingColors);

  vColor = vec4(instanceColors.rgb * diffuse, instanceColors.a);
}
`,
      fs: `\
#version 300 es
#define SHADER_NAME kasane-voxel-layer-fs
precision highp float;

in vec4 vColor;
out vec4 fragColor;

void main(void) {
  fragColor = vColor;
  fragColor = picking_filterHighlightColor(fragColor);
  fragColor = picking_filterPickingColor(fragColor);
}
`,
      modules: [project32, picking],
    });
  }

  initializeState() {
    this.getAttributeManager()?.addInstanced({
      instanceZs: {
        size: 1,
        type: "uint8",
        accessor: "getZ",
      },
      instanceXMin: {
        size: 1,
        type: "uint32",
        accessor: "getXMin",
      },
      instanceXMax: {
        size: 1,
        type: "uint32",
        accessor: "getXMax",
      },
      instanceYMin: {
        size: 1,
        type: "uint32",
        accessor: "getYMin",
      },
      instanceYMax: {
        size: 1,
        type: "uint32",
        accessor: "getYMax",
      },
      instanceFMin: {
        size: 1,
        type: "sint32",
        accessor: "getFMin",
      },
      instanceFMax: {
        size: 1,
        type: "sint32",
        accessor: "getFMax",
      },
      instanceColors: {
        size: 4,
        type: "unorm8",
        accessor: "getFillColor",
      },
    });
  }

  updateState(params: UpdateParameters<this>) {
    super.updateState(params);

    if (params.changeFlags.extensionsChanged) {
      if (this.state.model) {
        (this.state.model as Model).destroy();
      }
      this.setState({
        model: this._getModel(),
      });
      this.getAttributeManager()?.invalidateAll();
    }
  }

  _getModel() {
    const geometry = new CubeGeometry();
    return new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      geometry,
      isInstanced: true,
    });
  }
}
