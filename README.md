# SP Scope

[Open SP Scope on GitHub Pages](https://sergforce.github.io/sp-scope/)

SP Scope is a browser-based viewer for RF scattering parameters (S-parameters). Overlay measurements from different components, inspect complex traces on a Smith chart, and compare values at selected frequencies. Files are processed locally in your browser and stay on your device.

## Screenshots

These examples use two simulated two-port Touchstone files for band-pass filters centered at 2.42 GHz and 2.48 GHz.

### Compare transmission with frequency markers

At 2.4 GHz, the 2.42 GHz filter has lower insertion loss. At 2.5 GHz, the 2.48 GHz filter has lower loss. The marker table shows S21 for both filters at each selected frequency.

![SP Scope showing two S21 magnitude sweeps in dB with three frequency markers and their readings](docs/images/cartesian.png)

### Inspect input matching on a Smith chart

The S11 traces show how each filter's input match changes over the same 2–3 GHz sweep. Points closer to the center indicate a better match to 50 Ω.

![Smith chart with green and pink S11 traces for the two simulated filters](docs/images/smith.png)

## Quick start

1. Open [SP Scope](https://sergforce.github.io/sp-scope/) and drag two `.s2p` files onto the plot, or use **Add files**. Choose **Try sample** to explore the Cartesian controls without your own data.
2. Expand each file in **Workspace**. The viewer selects S21 magnitude when available and otherwise shows the first measurement. Check or uncheck traces to choose what appears on the plot.
3. To compare insertion loss, turn on **dB** beside both filenames and leave S21 magnitude visible for each file. Click a colored dot to change the trace color.
4. Hover over the plot to read values and sample frequencies. Scroll to zoom, drag to pan, and double-click or choose **Fit** to restore the full view.

Use **Smith** to inspect complex Touchstone traces. For example, select S11 to compare input reflections. Choose **Cartesian** to return to magnitude and phase versus frequency.

## Frequency markers

Enable **Markers** and click the plot to add a row at the nearest measured frequency. In Smith view, click near a trace to select its nearest measured point.

The table sorts rows by increasing frequency and gives each visible trace its own column. If files use different frequency grids, each cell uses the nearest sample in that file. Hover over a cell to check the actual sample frequency. Outside a file's sweep, the nearest sample is its endpoint.

Use **×** on a row to remove one marker or **Clear all** to remove every marker. Turning **Markers** off hides the table and preserves your selections. Use **×** beside a filename to unload it or **Clear workspace** to remove all files and markers.

## Supported file formats

| Format | What the viewer reads |
| --- | --- |
| Touchstone `.sNp` | Full S-parameter sweeps such as `.s1p`, `.s2p`, `.s3p`, and `.s11p`. The extension supplies the port count. Supported frequency units are Hz, kHz, MHz, and GHz. |
| Numeric tables `.sp`, `.csv`, `.txt`, `.dat` | Comma, semicolon, tab, or whitespace separators, with an optional header row. Use the first column for increasing X values and the remaining columns for measurements. |
| ZIP `.zip` | Loads `.sp` and `.sNp` files from the archive, including subfolders. Other entries are ignored. |

Touchstone data can use **DB** (decibels and angle), **MA** (linear magnitude and angle), or **RI** (real and imaginary parts). The viewer derives magnitude and phase from RI pairs. The **dB** switch changes the magnitude display for each file independently.

For multiport files, the current parser assumes the order S11, S21, S31, …, S12, S22, … . Check the order in your file before interpreting directional measurements. A file written in row order will have its off-diagonal labels transposed.

## License

[MIT](LICENSE)
