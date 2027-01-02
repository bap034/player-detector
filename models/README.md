# Models

`yolox_s.onnx`: YOLOX-s, the person detector the page runs on the panorama (in the browser, on the
visitor's computer). From the YOLOX project's GitHub release 0.1.1rc0
(https://github.com/Megvii-BaseDetection/YOLOX), unchanged; Copyright (c) Megvii Inc., Apache License 2.0
(https://www.apache.org/licenses/LICENSE-2.0). SHA-256
`c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063`.

The runtime that runs it, ONNX Runtime Web 1.31.1 (MIT), is loaded from jsDelivr when it's first needed.

`person_matcher.bin` (used by the tracking lab): a person re-identification model by Tencent Youtu Lab, from OpenCV's model
zoo (https://huggingface.co/opencv/person_reid_youtureid, `person_reid_youtu_2021nov.onnx`, SHA-256
`0579683334d4b9440221606dcb461656dd0dc64143b18f48faedaced9b4f580d`); Copyright (C) 2021, Shenzhen Institute of Artificial
Intelligence and Robotics for Society, Apache License 2.0. **Changed**: its big weights are kept in 8 bits with a scale per
channel, for a download of 27 MB instead of 107 MB, and turned back to ordinary numbers in the browser
(`lab/packed_model.js`). Made with `node scripts/pack_model.mjs person_reid_youtu_2021nov.onnx models/person_matcher.bin`.
It told the same 52 of 53 crossings right as the original. SHA-256 `c94ade07c3454604b1d4f19b1681558f1a64b7610dc86fba7956ca5fce6a1583`.
